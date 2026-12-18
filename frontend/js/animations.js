export function prefersReducedMotion() {
  return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

export function initScrollHeader(selector = '.site-header', threshold = 12) {
  const header = typeof selector === 'string' ? document.querySelector(selector) : selector;
  if (!header) return () => {};

  if (header.dataset.scrollHeaderBound === 'true') {
    return () => {};
  }
  header.dataset.scrollHeaderBound = 'true';

  let lastScrolled = null;
  let rafId = 0;

  const update = () => {
    rafId = 0;
    const isScrolled = window.scrollY > threshold;
    if (isScrolled !== lastScrolled) {
      header.classList.toggle('is-scrolled', isScrolled);
      lastScrolled = isScrolled;
    }
  };

  const onScroll = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(update);
    }
  };

  update();
  window.addEventListener('scroll', onScroll, { passive: true });

  return () => {
    window.removeEventListener('scroll', onScroll);
    if (rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
    }
    delete header.dataset.scrollHeaderBound;
  };
}

export function animateStaggerCards(selectorOrElements, options = {}) {
  const {
    y = 14,
    duration = 0.45,
    stagger = 0.055,
    ease = 'power2.out',
  } = options;

  const elements =
    typeof selectorOrElements === 'string'
      ? Array.from(document.querySelectorAll(selectorOrElements))
      : Array.from(selectorOrElements || []).filter(Boolean);

  if (!elements.length) return;

  if (prefersReducedMotion()) {
    elements.forEach((el) => {
      el.style.opacity = '';
      el.style.transform = '';
    });
    return;
  }

  if (window.gsap) {
    try {
      window.gsap.fromTo(
        elements,
        { y, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration,
          stagger,
          ease,
          clearProps: 'transform,opacity',
        }
      );
      return;
    } catch {
      elements.forEach((el) => {
        el.style.opacity = '';
        el.style.transform = '';
      });
    }
  }

  elements.forEach((el, index) => {
    if (typeof el.animate === 'function') {
      el.animate(
        [
          { opacity: 0, transform: `translateY(${y}px)` },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        {
          duration: Math.round(duration * 1000),
          delay: Math.round(index * stagger * 1000),
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          fill: 'backwards',
        }
      );
    }
  });
}

export function initAmbientEffects() {
  if (prefersReducedMotion()) return;
  const finePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (!finePointer) return;

  let cursorRaf = 0;
  let nextX = window.innerWidth * 0.5;
  let nextY = window.innerHeight * 0.22;

  const applyCursor = () => {
    cursorRaf = 0;
    document.body.style.setProperty('--cursor-x', `${Math.round(nextX)}px`);
    document.body.style.setProperty('--cursor-y', `${Math.round(nextY)}px`);
  };

  window.addEventListener(
    'pointermove',
    (e) => {
      nextX = e.clientX;
      nextY = e.clientY;
      if (!cursorRaf) {
        cursorRaf = window.requestAnimationFrame(applyCursor);
      }
    },
    { passive: true }
  );

  document.querySelectorAll('.card--interactive').forEach((card) => {
    card.addEventListener(
      'pointermove',
      (e) => {
        const rect = card.getBoundingClientRect();
        const x = Math.round(e.clientX - rect.left);
        const y = Math.round(e.clientY - rect.top);
        card.style.setProperty('--spot-x', `${x}px`);
        card.style.setProperty('--spot-y', `${y}px`);
      },
      { passive: true }
    );
  });

  const aura = document.querySelector('.hero__aura');
  if (aura) {
    let parallaxRaf = 0;
    const updateParallax = () => {
      parallaxRaf = 0;
      const offset = Math.min(window.scrollY * 0.14, 72);
      aura.style.marginTop = `${Math.round(offset)}px`;
    };
    window.addEventListener(
      'scroll',
      () => {
        if (!parallaxRaf) {
          parallaxRaf = window.requestAnimationFrame(updateParallax);
        }
      },
      { passive: true }
    );
  }
}

export function initLandingAnimations() {
  const revealEls = document.querySelectorAll('.reveal-on-scroll');
  const heroItems = document.querySelectorAll('.hero-animate');
  const titleAccent = document.querySelector('.hero__title-accent');

  if (prefersReducedMotion()) {
    revealEls.forEach((el) => el.classList.add('is-visible'));
    heroItems.forEach((el) => {
      el.style.opacity = '';
      el.style.transform = '';
    });
    return;
  }

  if (window.gsap && heroItems.length) {
    try {
      window.gsap.fromTo(
        heroItems,
        { y: 18, opacity: 0 },
        {
          y: 0,
          opacity: 1,
          duration: 0.62,
          stagger: 0.085,
          ease: 'power3.out',
          clearProps: 'transform,opacity',
        }
      );
      if (titleAccent) {
        window.gsap.fromTo(
          titleAccent,
          { y: 10, opacity: 0 },
          {
            y: 0,
            opacity: 1,
            duration: 0.55,
            delay: 0.18,
            ease: 'power3.out',
            clearProps: 'transform,opacity',
          }
        );
      }
    } catch {
      heroItems.forEach((el) => {
        el.style.opacity = '';
        el.style.transform = '';
      });
    }
  }

  if ('IntersectionObserver' in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        let batchIndex = 0;
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;

          const target = entry.target;
          const delayMs = Math.min(batchIndex * 55, 220);
          batchIndex += 1;

          if (delayMs > 0) {
            target.style.transitionDelay = `${delayMs}ms`;
            target.addEventListener(
              'transitionend',
              () => {
                target.style.transitionDelay = '';
              },
              { once: true }
            );
          }

          target.classList.add('is-visible');
          observer.unobserve(target);
        });
      },
      { threshold: 0.06, rootMargin: '0px 0px -24px 0px' }
    );
    revealEls.forEach((el) => observer.observe(el));
  } else {
    revealEls.forEach((el) => el.classList.add('is-visible'));
  }
}

export function animateCounter(el, targetValue, suffix = '') {
  if (!el) return;
  const finalVal = Number(targetValue);
  if (!Number.isFinite(finalVal)) {
    el.textContent = String(targetValue ?? '—');
    return;
  }

  if (prefersReducedMotion()) {
    el.textContent = `${finalVal}${suffix}`;
    return;
  }

  const start = 0;
  const duration = 680;
  const startTime = performance.now();

  const tick = (now) => {
    const progress = Math.min(1, (now - startTime) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const current = Math.round(start + (finalVal - start) * eased);
    el.textContent = `${current}${suffix}`;
    if (progress < 1) {
      requestAnimationFrame(tick);
    }
  };
  requestAnimationFrame(tick);
}
