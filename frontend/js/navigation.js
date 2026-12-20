const SIDEBAR_STORAGE_KEY = 'fixpilot_sidebar_collapsed';

function bindScrollSpy(entries, onActivate, { offset = 140 } = {}) {
  if (!entries.length) return () => {};

  let rafId = 0;
  let lockUntilMs = 0;

  const updateActive = () => {
    rafId = 0;
    if (Date.now() < lockUntilMs) return;

    const scrollTop = window.scrollY || document.documentElement.scrollTop || 0;
    const viewportBottom = scrollTop + window.innerHeight;
    const docHeight = document.documentElement.scrollHeight;

    // If scrolled to the very bottom, activate the last visible section
    if (viewportBottom >= docHeight - 12) {
      onActivate(entries[entries.length - 1]);
      return;
    }

    const triggerY = scrollTop + offset;
    let activeEntry = entries[0];
    for (const entry of entries) {
      const rect = entry.section.getBoundingClientRect();
      const top = rect.top + scrollTop;
      if (top <= triggerY) {
        activeEntry = entry;
      } else {
        break;
      }
    }

    onActivate(activeEntry);
  };

  const onScroll = () => {
    if (!rafId) {
      rafId = window.requestAnimationFrame(updateActive);
    }
  };

  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', onScroll, { passive: true });
  updateActive();

  return {
    lock(ms = 650) {
      lockUntilMs = Date.now() + ms;
    },
    destroy() {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    },
  };
}

export function initHeaderNavigation() {
  const sidebar = document.getElementById('app-sidebar');
  const backdrop = document.getElementById('app-sidebar-backdrop');
  const toggleBtn = document.getElementById('nav-toggle');
  const closeBtn = document.getElementById('app-sidebar-close');
  const collapseBtn = document.getElementById('sidebar-collapse-btn');

  if (collapseBtn) {
    try {
      const saved = localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
      document.body.classList.toggle('sidebar-collapsed', saved);
      collapseBtn.setAttribute('aria-expanded', String(!saved));
      collapseBtn.setAttribute('aria-label', saved ? 'Expand sidebar' : 'Collapse sidebar');
    } catch {
      // Ignore storage errors
    }

    collapseBtn.addEventListener('click', () => {
      const isCollapsed = document.body.classList.toggle('sidebar-collapsed');
      collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
      collapseBtn.setAttribute('aria-label', isCollapsed ? 'Expand sidebar' : 'Collapse sidebar');
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(isCollapsed));
      } catch {
        // Ignore storage errors
      }
    });
  }

  const closeDrawer = () => {
    sidebar?.classList.remove('is-open');
    backdrop?.classList.remove('is-visible');
    toggleBtn?.setAttribute('aria-expanded', 'false');
  };

  const openDrawer = () => {
    sidebar?.classList.add('is-open');
    backdrop?.classList.add('is-visible');
    toggleBtn?.setAttribute('aria-expanded', 'true');
  };

  toggleBtn?.addEventListener('click', () => {
    if (sidebar?.classList.contains('is-open')) {
      closeDrawer();
    } else {
      openDrawer();
    }
  });

  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  const hashEntries = [];
  sidebar?.querySelectorAll('a.app-sidebar__link[href^="#"]').forEach((link) => {
    const id = link.getAttribute('href')?.slice(1);
    const section = id ? document.getElementById(id) : null;
    if (section) {
      hashEntries.push({ link, section });
    }
  });

  const scrollSpy = bindScrollSpy(hashEntries, (active) => {
    if (!active) return;
    sidebar?.querySelectorAll('.app-sidebar__link').forEach((el) => el.classList.remove('is-active'));
    active.link.classList.add('is-active');
  });

  sidebar?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      closeDrawer();
      if (link.getAttribute('href')?.startsWith('#')) {
        scrollSpy?.lock?.(700);
        sidebar.querySelectorAll('.app-sidebar__link').forEach((el) => el.classList.remove('is-active'));
        link.classList.add('is-active');
      }
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && sidebar?.classList.contains('is-open')) {
      closeDrawer();
      toggleBtn?.focus();
    }
  });
}

export function initDashboardNavigation({ onSectionSelect } = {}) {
  const menuBtn = document.getElementById('dash-menu-btn');
  const closeBtn = document.getElementById('dash-sidebar-close');
  const sidebar = document.getElementById('dash-sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  const navItems = document.querySelectorAll('.dash-nav__item[data-section]');

  const closeDrawer = () => {
    sidebar?.classList.remove('is-open');
    backdrop?.classList.remove('is-visible');
    menuBtn?.setAttribute('aria-expanded', 'false');
  };

  const openDrawer = () => {
    sidebar?.classList.add('is-open');
    backdrop?.classList.add('is-visible');
    menuBtn?.setAttribute('aria-expanded', 'true');
  };

  menuBtn?.addEventListener('click', openDrawer);
  closeBtn?.addEventListener('click', closeDrawer);
  backdrop?.addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeDrawer();
    }
  });

  const sectionMap = {
    overview: 'section-overview',
    performance: 'section-performance',
    responsiveness: 'section-responsiveness',
    issues: 'section-issues',
    'ai-insights': 'section-ai-insights',
    repair: 'section-repair',
    screenshots: 'section-screenshots',
  };

  const dashEntries = [];
  navItems.forEach((btn) => {
    const key = btn.getAttribute('data-section') || '';
    const targetId = sectionMap[key];
    const section = targetId ? document.getElementById(targetId) : null;
    if (section) {
      dashEntries.push({ btn, key, section });
    }
  });

  let activeFilterGroup = '';
  const dashScrollSpy = bindScrollSpy(
    dashEntries,
    (active) => {
      if (!active) return;
      if (active.key === 'issues' && (activeFilterGroup === 'functionality' || activeFilterGroup === 'network')) {
        return;
      }
      activeFilterGroup = '';
      navItems.forEach((item) => item.classList.remove('is-active'));
      active.btn.classList.add('is-active');
    },
    { offset: 180 }
  );

  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const sectionKey = btn.getAttribute('data-section') || 'overview';
      activeFilterGroup = sectionKey === 'functionality' || sectionKey === 'network' ? sectionKey : '';
      dashScrollSpy?.lock?.(750);
      navItems.forEach((item) => item.classList.remove('is-active'));
      btn.classList.add('is-active');
      closeDrawer();
      if (typeof onSectionSelect === 'function') {
        onSectionSelect(sectionKey);
      }
    });
  });
}
