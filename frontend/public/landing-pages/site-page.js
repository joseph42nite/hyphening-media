/* Slide-out menu for the static landing pages that use site-page.css. */
(function () {
  var drawer = document.getElementById('menu');
  var opener = document.querySelector('[data-menu-open]');
  if (!drawer || !opener) return;
  var closer = drawer.querySelector('[data-menu-close]');

  function set(open) {
    if (open === drawer.classList.contains('open')) return;
    drawer.classList.toggle('open', open);
    opener.setAttribute('aria-expanded', String(open));
    (open ? closer : opener).focus();
  }
  opener.addEventListener('click', function () { set(true); });
  closer.addEventListener('click', function () { set(false); });
  drawer.addEventListener('click', function (e) { if (e.target === drawer) set(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') set(false); });
})();
