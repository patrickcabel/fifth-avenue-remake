(() => {
  const notice = document.getElementById('hours-notice');
  const reopen = document.getElementById('hours-notice-reopen');
  if (!notice || !reopen) return;

  const storageKey = 'fifth-avenue-hours-notice-december-2026';
  const dismissed = () => {
    try { return localStorage.getItem(storageKey) === 'dismissed'; } catch { return false; }
  };
  const rememberDismissal = () => {
    try { localStorage.setItem(storageKey, 'dismissed'); } catch { /* Private browsing. */ }
  };

  const open = () => {
    notice.hidden = false;
    document.body.classList.add('hours-notice-open');
    notice.querySelector('.hours-notice-close')?.focus();
  };
  const close = () => {
    notice.hidden = true;
    document.body.classList.remove('hours-notice-open');
    rememberDismissal();
    reopen.focus();
  };

  notice.addEventListener('click', (event) => {
    if (event.target.closest('[data-hours-notice-close]')) close();
  });
  reopen.addEventListener('click', open);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !notice.hidden) close();
  });

  if (!dismissed()) window.setTimeout(open, 700);
})();
