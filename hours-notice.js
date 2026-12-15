(() => {
  const notice = document.getElementById('hours-notice');
  const reopen = document.getElementById('hours-notice-reopen');
  if (!notice || !reopen) return;

  const open = () => {
    notice.hidden = false;
    reopen.hidden = true;
    document.body.classList.add('hours-notice-open');
    notice.querySelector('.hours-notice-close')?.focus();
  };
  const close = () => {
    notice.hidden = true;
    reopen.hidden = false;
    document.body.classList.remove('hours-notice-open');
    reopen.focus();
  };

  notice.addEventListener('click', (event) => {
    if (event.target.closest('[data-hours-notice-close]')) close();
  });
  reopen.addEventListener('click', open);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !notice.hidden) close();
  });

  open();
})();
