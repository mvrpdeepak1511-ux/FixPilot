import { GoogleGenAI } from '@google/genai';
import { env } from '../config/environment.js';
import { isAbortError, sleep } from '../utils/helpers.js';
import { createLogger } from '../utils/logger.js';

const logger = createLogger('geminiClient');

let cachedClient = null;
let cachedApiKey = null;

/**
 * Returns a memoized GoogleGenAI client for the given API key.
 */
export function getGeminiClient(apiKey = env.GEMINI_API_KEY) {
  const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (!normalizedKey) {
    throw new GeminiClientError('GEMINI_API_KEY is missing or empty', {
      code: 'MISSING_API_KEY',
      transient: false,
    });
  }

  if (cachedClient && cachedApiKey === normalizedKey) {
    return cachedClient;
  }

  cachedClient = new GoogleGenAI({ apiKey: normalizedKey });
  cachedApiKey = normalizedKey;
  return cachedClient;
}

export class GeminiClientError extends Error {
  constructor(message, { code = 'GEMINI_ERROR', status = null, transient = false, cause = null } = {}) {
    super(message);
    this.name = 'GeminiClientError';
    this.code = code;
    this.status = status;
    this.transient = transient;
    if (cause) this.cause = cause;
  }
}

/**
 * Extracts text from a Gemini Interactions API response.
 * Uses `interaction.output_text` first, then falls back to `interaction.steps`
 * `model_output` text content blocks when `output_text` is null/empty.
 */
export function extractInteractionText(interaction) {
  if (!interaction || typeof interaction !== 'object') {
    return null;
  }

  if (typeof interaction.output_text === 'string' && interaction.output_text.trim().length > 0) {
    return interaction.output_text.trim();
  }

  if (Array.isArray(interaction.steps)) {
    const collectedChunks = [];
    for (let i = interaction.steps.length - 1; i >= 0; i -= 1) {
      const step = interaction.steps[i];
      if (!step || typeof step !== 'object') continue;
      if (step.type === 'user_input') break;
      if (step.type === 'model_output' && Array.isArray(step.content)) {
        const stepText = step.content
          .filter((item) => item && item.type === 'text' && typeof item.text === 'string')
          .map((item) => item.text)
          .join('');
        if (stepText.trim().length > 0) {
          collectedChunks.unshift(stepText);
        }
      }
    }
    const combined = collectedChunks.join('').trim();
    if (combined.length > 0) {
      return combined;
    }
  }

  return null;
}

/**
 * Determines whether an error from the Gemini SDK or transport is transient and safe to retry.
 */
export function isTransientGeminiError(err) {
  if (!err) return false;
  if (err instanceof GeminiClientError) {
    return Boolean(err.transient);
  }

  const status = Number(err.status ?? err.statusCode ?? err?.response?.status ?? 0);
  if (status === 429 || status === 408 || (status >= 500 && status <= 599)) {
    return true;
  }
  if (status >= 400 && status < 500) {
    return false;
  }

  const code = String(err.code || '').toUpperCase();
  if (
    ['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'ENOTFOUND', 'UND_ERR_CONNECT_TIMEOUT', 'AI_TIMEOUT'].includes(
      code
    )
  ) {
    return true;
  }

  const message = String(err.message || '').toLowerCase();
  if (
    message.includes('timed out') ||
    message.includes('timeout') ||
    message.includes('rate limit') ||
    message.includes('resource_exhausted') ||
    message.includes('quota') ||
    message.includes('temporarily unavailable') ||
    message.includes('unavailable') ||
    message.includes('503') ||
    message.includes('502') ||
    message.includes('500') ||
    message.includes('429') ||
    message.includes('network') ||
    message.includes('fetch failed')
  ) {
    return true;
  }

  return false;
}

function createAttemptTimeoutRace(promiseFactory, timeoutMs, externalSignal) {
  return new Promise((resolve, reject) => {
    if (externalSignal?.aborted) {
      const cancelErr = new Error('Scan cancelled');
      cancelErr.code = 'SCAN_CANCELLED';
      reject(cancelErr);
      return;
    }

    const attemptController = new AbortController();
    let settled = false;

    const cleanup = () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    };

    const onExternalAbort = () => {
      if (settled) return;
      settled = true;
      attemptController.abort();
      cleanup();
      const cancelErr = new Error('Scan cancelled');
      cancelErr.code = 'SCAN_CANCELLED';
      reject(cancelErr);
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      attemptController.abort();
      cleanup();
      reject(
        new GeminiClientError(`Gemini request timed out after ${timeoutMs}ms`, {
          code: 'AI_TIMEOUT',
          transient: true,
        })
      );
    }, timeoutMs);

    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    Promise.resolve()
      .then(() => promiseFactory(attemptController.signal))
      .then((res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      })
      .catch((err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      });
  });
}

/**
 * Calls Gemini Interactions API with structured JSON output, timeout enforcement,
 * and bounded exponential-backoff retries for transient failures.
 */
export async function requestStructuredDiagnosis({
  systemInstruction,
  input,
  jsonSchema,
  model = env.GEMINI_MODEL || 'gemini-3.8-flash',
  apiKey = env.GEMINI_API_KEY,
  timeoutMs = env.AI_TIMEOUT_MS,
  maxRetries = env.AI_MAX_RETRIES,
  signal,
  client,
}) {
  const activeClient = client || getGeminiClient(apiKey);
  const effectiveTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 25000;
  const effectiveRetries = Number.isFinite(maxRetries) && maxRetries >= 0 ? Math.min(maxRetries, 5) : 2;
  const targetModel = model || 'gemini-3.8-flash';

  let lastError = null;

  for (let attempt = 0; attempt <= effectiveRetries; attempt += 1) {
    if (signal?.aborted) {
      const cancelErr = new Error('Scan cancelled');
      cancelErr.code = 'SCAN_CANCELLED';
      throw cancelErr;
    }

    try {
      const interaction = await createAttemptTimeoutRace(
        (attemptSignal) =>
          activeClient.interactions.create(
            {
              model: targetModel,
              system_instruction: systemInstruction,
              input,
              response_format: jsonSchema,
              response_mime_type: 'application/json',
              generation_config: {
                temperature: 0.2,
                max_output_tokens: 4096,
              },
              store: false,
            },
            { signal: attemptSignal }
          ),
        effectiveTimeout,
        signal
      );

      const rawText = extractInteractionText(interaction);
      if (!rawText) {
        throw new GeminiClientError('Gemini returned an empty response payload', {
          code: 'EMPTY_AI_RESPONSE',
          transient: true,
        });
      }

      return {
        rawText,
        interactionId: interaction?.id || null,
        model: interaction?.model || targetModel,
        usage: interaction?.usage || null,
      };
    } catch (err) {
      if (signal?.aborted || isAbortError(err)) {
        throw err;
      }

      lastError = err;
      const canRetry = attempt < effectiveRetries && isTransientGeminiError(err);
      logger.warn('Gemini interaction attempt failed', {
        attempt: attempt + 1,
        maxAttempts: effectiveRetries + 1,
        willRetry: canRetry,
        code: err?.code || null,
        status: err?.status || err?.statusCode || null,
        message: err?.message || 'Unknown error',
      });

      if (!canRetry) {
        break;
      }

      const backoffMs = Math.min(4000, 400 * 2 ** attempt) + Math.floor(Math.random() * 150);
      await sleep(backoffMs, signal);
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Gemini request failed');
}
