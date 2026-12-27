// The top menu: on a wide screen every link sits in the bar, so its details stay open;
// on a phone they fold under Menu, and Escape closes them.
const menu = document.querySelector('.top details');
const wide = matchMedia('(min-width: 881px)');
const syncMenu = () => { menu.open = wide.matches; };
wide.addEventListener('change', syncMenu);
syncMenu();
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || wide.matches || !menu.open) return;
  menu.open = false;
  menu.querySelector('summary').focus();
});
