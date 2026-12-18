const SIDEBAR_STORAGE_KEY = 'fixpilot_sidebar_collapsed';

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

  sidebar?.querySelectorAll('a').forEach((link) => {
    link.addEventListener('click', () => {
      closeDrawer();
      if (link.getAttribute('href')?.startsWith('#')) {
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

  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      const sectionKey = btn.getAttribute('data-section') || 'overview';
      navItems.forEach((item) => item.classList.remove('is-active'));
      btn.classList.add('is-active');
      closeDrawer();
      if (typeof onSectionSelect === 'function') {
        onSectionSelect(sectionKey);
      }
    });
  });
}
