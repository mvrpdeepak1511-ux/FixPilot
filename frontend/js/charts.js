import { animateCounter, prefersReducedMotion } from './animations.js';
import { CATEGORY_LABELS, escapeHtml, getScoreClassification } from './utilities.js';

let severityChartInstance = null;
let categoryChartInstance = null;

const SEVERITY_COLORS = Object.freeze({
  critical: '#FB7185',
  high: '#FB923C',
  medium: '#FBBF24',
  low: '#60A5FA',
  healthy: '#34D399',
});

function hexToRgba(hex, alpha) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return `rgba(124, 108, 255, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function createVerticalGradient(canvas, color, topAlpha = 0.92, bottomAlpha = 0.36) {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return color;
    const height = canvas.clientHeight || 260;
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, hexToRgba(color, topAlpha));
    gradient.addColorStop(1, hexToRgba(color, bottomAlpha));
    return gradient;
  } catch {
    return color;
  }
}

function createDoughnutGradient(canvas, color) {
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return color;
    const height = canvas.clientHeight || 240;
    const gradient = ctx.createLinearGradient(0, 0, 0, height);
    gradient.addColorStop(0, hexToRgba(color, 0.96));
    gradient.addColorStop(1, hexToRgba(color, 0.7));
    return gradient;
  } catch {
    return color;
  }
}

const TOOLTIP_STYLE = Object.freeze({
  backgroundColor: '#141822',
  borderColor: 'rgba(255, 255, 255, 0.12)',
  borderWidth: 1,
  titleColor: '#F5F7FA',
  bodyColor: '#A1A8B5',
  titleFont: { family: 'Inter, sans-serif', size: 12, weight: '600' },
  bodyFont: { family: 'JetBrains Mono, monospace', size: 12, weight: '500' },
  padding: 11,
  cornerRadius: 8,
  displayColors: true,
  boxWidth: 9,
  boxHeight: 9,
  boxPadding: 5,
});

export function renderHealthRing(score, insufficientData = false) {
  const ringEl = document.getElementById('health-ring-progress');
  const numberEl = document.getElementById('health-score-number');
  const badgeEl = document.getElementById('health-classification-badge');

  const meta = insufficientData ? getScoreClassification(null) : getScoreClassification(score);
  const circumference = 2 * Math.PI * 42;

  if (badgeEl) {
    badgeEl.className = `badge ${meta.badgeClass}`;
    badgeEl.textContent = meta.label;
  }

  if (insufficientData || score === null || score === undefined) {
    if (numberEl) {
      numberEl.textContent = 'N/A';
      numberEl.style.color = meta.color;
    }
    if (ringEl) {
      ringEl.style.stroke = meta.color;
      ringEl.style.filter = 'none';
      ringEl.style.strokeDashoffset = String(circumference);
    }
    return;
  }

  const clamped = Math.max(0, Math.min(100, Math.round(Number(score))));
  if (numberEl) {
    numberEl.style.color = '#F5F7FA';
  }
  if (ringEl) {
    ringEl.style.stroke = meta.color;
    ringEl.style.filter = `drop-shadow(0 0 8px ${hexToRgba(meta.color, 0.32)})`;
    const offset = circumference - (clamped / 100) * circumference;
    requestAnimationFrame(() => {
      ringEl.style.strokeDashoffset = String(offset);
    });
  }
  animateCounter(numberEl, clamped);
}

function renderSeverityFallback(counts) {
  const fallback = document.getElementById('severity-chart-fallback');
  const canvas = document.getElementById('severity-chart');
  if (!fallback) return;
  if (canvas) {
    canvas.hidden = true;
    if (canvas.parentElement) canvas.parentElement.hidden = true;
  }
  fallback.hidden = false;

  const total = Math.max(1, counts.critical + counts.high + counts.medium + counts.low);
  const rows = [
    { label: 'Critical', count: counts.critical, color: SEVERITY_COLORS.critical },
    { label: 'High', count: counts.high, color: SEVERITY_COLORS.high },
    { label: 'Medium', count: counts.medium, color: SEVERITY_COLORS.medium },
    { label: 'Low', count: counts.low, color: SEVERITY_COLORS.low },
  ];

  fallback.innerHTML = rows
    .map((r) => {
      const pct = Math.round((r.count / total) * 100);
      return `
      <div class="preview-bar-item">
        <div class="preview-bar-item__head">
          <span class="preview-bar-item__label">
            <span class="preview-bar-item__dot" style="background:${r.color};"></span>
            ${r.label}
          </span>
          <span class="tabular-nums">${r.count}</span>
        </div>
        <div class="preview-bar-track">
          <div class="preview-bar-fill" style="width:${pct}%;background:linear-gradient(90deg, ${hexToRgba(r.color, 0.72)}, ${r.color});"></div>
        </div>
      </div>`;
    })
    .join('');
}

export function renderSeverityChart(counts) {
  const canvas = document.getElementById('severity-chart');
  const fallback = document.getElementById('severity-chart-fallback');
  if (!canvas) return;

  if (!window.Chart) {
    renderSeverityFallback(counts);
    return;
  }

  if (fallback) fallback.hidden = true;
  canvas.hidden = false;
  if (canvas.parentElement) canvas.parentElement.hidden = false;

  if (severityChartInstance) {
    severityChartInstance.destroy();
  }

  const values = [counts.critical || 0, counts.high || 0, counts.medium || 0, counts.low || 0];
  const hasAny = values.some((v) => v > 0);
  const palette = hasAny
    ? [SEVERITY_COLORS.critical, SEVERITY_COLORS.high, SEVERITY_COLORS.medium, SEVERITY_COLORS.low]
    : [SEVERITY_COLORS.healthy];

  severityChartInstance = new window.Chart(canvas, {
    type: 'doughnut',
    data: {
      labels: hasAny ? ['Critical', 'High', 'Medium', 'Low'] : ['No Issues Detected'],
      datasets: [
        {
          data: hasAny ? values : [1],
          backgroundColor: palette.map((c) => createDoughnutGradient(canvas, c)),
          hoverBackgroundColor: palette,
          borderColor: '#10131A',
          borderWidth: 2.5,
          borderRadius: hasAny ? 4 : 0,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '70%',
      animation: {
        duration: prefersReducedMotion() ? 0 : 650,
        easing: 'easeOutQuart',
      },
      plugins: {
        legend: {
          position: 'bottom',
          labels: {
            color: '#A1A8B5',
            padding: 16,
            boxWidth: 10,
            boxHeight: 10,
            usePointStyle: true,
            pointStyle: 'circle',
            font: {
              family: 'Inter, sans-serif',
              size: 12,
              weight: '500',
            },
          },
        },
        tooltip: {
          ...TOOLTIP_STYLE,
          callbacks: {
            label(ctx) {
              if (!hasAny) return ' 0 issues detected';
              const val = Number(ctx.raw || 0);
              const total = values.reduce((acc, n) => acc + n, 0) || 1;
              const share = Math.round((val / total) * 100);
              return ` ${ctx.label}: ${val} (${share}%)`;
            },
          },
        },
      },
    },
  });
}

function renderCategoryFallback(entries) {
  const fallback = document.getElementById('category-chart-fallback');
  const canvas = document.getElementById('category-chart');
  if (!fallback) return;
  if (canvas) {
    canvas.hidden = true;
    if (canvas.parentElement) canvas.parentElement.hidden = true;
  }
  fallback.hidden = false;

  fallback.innerHTML = entries
    .map((entry) => {
      const score = entry.score === null ? 0 : entry.score;
      const meta = getScoreClassification(entry.score);
      return `
        <div class="preview-bar-item">
          <div class="preview-bar-item__head">
            <span>${escapeHtml(entry.label)}</span>
            <span class="tabular-nums">${entry.score === null ? 'N/A' : `${score} / 100`}</span>
          </div>
          <div class="preview-bar-track">
            <div class="preview-bar-fill" style="width:${score}%;background:linear-gradient(90deg, ${hexToRgba(meta.color, 0.72)}, ${meta.color});"></div>
          </div>
        </div>`;
    })
    .join('');
}

export function renderCategoryChart(categoryScores = {}) {
  const canvas = document.getElementById('category-chart');
  const fallback = document.getElementById('category-chart-fallback');
  if (!canvas) return;

  const entries = Object.keys(CATEGORY_LABELS).map((key) => {
    const raw = categoryScores[key];
    const score =
      raw && typeof raw === 'object'
        ? raw.measurable === false || raw.score === null
          ? null
          : Number(raw.score ?? 100)
        : raw === null || raw === undefined
          ? null
          : Number(raw);
    return {
      key,
      label: CATEGORY_LABELS[key],
      score: Number.isFinite(score) ? score : null,
    };
  });

  if (!window.Chart) {
    renderCategoryFallback(entries);
    return;
  }

  if (fallback) fallback.hidden = true;
  canvas.hidden = false;
  if (canvas.parentElement) canvas.parentElement.hidden = false;

  if (categoryChartInstance) {
    categoryChartInstance.destroy();
  }

  const colors = entries.map((e) => getScoreClassification(e.score).color);

  categoryChartInstance = new window.Chart(canvas, {
    type: 'bar',
    data: {
      labels: entries.map((e) => e.label),
      datasets: [
        {
          label: 'Category Score',
          data: entries.map((e) => (e.score === null ? 0 : e.score)),
          backgroundColor: colors.map((c) => createVerticalGradient(canvas, c, 0.92, 0.36)),
          hoverBackgroundColor: colors,
          borderColor: colors.map((c) => hexToRgba(c, 0.85)),
          borderWidth: 1,
          borderRadius: 6,
          borderSkipped: false,
          maxBarThickness: 28,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: {
        duration: prefersReducedMotion() ? 0 : 650,
        easing: 'easeOutQuart',
      },
      scales: {
        y: {
          min: 0,
          max: 100,
          border: { display: false },
          grid: {
            color: 'rgba(255, 255, 255, 0.05)',
            drawTicks: false,
          },
          ticks: {
            color: '#768092',
            padding: 8,
            stepSize: 25,
            font: {
              family: 'JetBrains Mono, monospace',
              size: 11,
            },
          },
        },
        x: {
          border: { color: 'rgba(255, 255, 255, 0.08)' },
          grid: { display: false },
          ticks: {
            color: '#A1A8B5',
            maxRotation: 28,
            minRotation: 10,
            font: {
              family: 'Inter, sans-serif',
              size: 11,
            },
          },
        },
      },
      plugins: {
        legend: { display: false },
        tooltip: {
          ...TOOLTIP_STYLE,
          callbacks: {
            label(ctx) {
              const entry = entries[ctx.dataIndex];
              if (!entry || entry.score === null) return ' Score: Unavailable';
              return ` Score: ${Math.round(entry.score)} / 100`;
            },
          },
        },
      },
    },
  });
}
