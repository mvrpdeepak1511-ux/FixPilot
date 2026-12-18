import { initScrollHeader } from './animations.js';

export function initHeaderNavigation() {
  const toggleBtn = document.getElementById('nav-toggle');
  const nav = document.getElementById('site-nav');

  initScrollHeader('.site-header', 12);

  if (toggleBtn && nav) {
    toggleBtn.addEventListener('click', () => {
      const isOpen = nav.classList.toggle('is-open');
      toggleBtn.setAttribute('aria-expanded', String(isOpen));
    });

    nav.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => {
        nav.classList.remove('is-open');
        toggleBtn.setAttribute('aria-expanded', 'false');
      });
    });

    document.addEventListener('click', (event) => {
      if (!nav.contains(event.target) && !toggleBtn.contains(event.target)) {
        nav.classList.remove('is-open');
        toggleBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }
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
