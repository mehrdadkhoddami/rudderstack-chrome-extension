function attachJsonScrollbar(viewer, viewport) {
  const scrollbar = document.createElement('div');
  scrollbar.className = 'json-scrollbar';
  scrollbar.hidden = true;
  scrollbar.tabIndex = 0;
  scrollbar.setAttribute('role', 'region');
  scrollbar.setAttribute('aria-label', 'Scroll event JSON horizontally');

  const spacer = document.createElement('div');
  scrollbar.append(spacer);
  viewer.append(scrollbar);

  viewport.addEventListener('scroll', () => { scrollbar.scrollLeft = viewport.scrollLeft; });
  scrollbar.addEventListener('scroll', () => { viewport.scrollLeft = scrollbar.scrollLeft; });
}

function watchJsonScrollbars(list) {
  let frame;

  function update() {
    frame = undefined;
    const windowBottom = document.documentElement.clientHeight;
    for (const card of list.querySelectorAll('.item:not(.hidden) > .value-container.expanded')) {
      const scrollbar = card.querySelector('.inside-value-container:not([hidden]) > .json-scrollbar');
      if (!scrollbar) continue;

      const viewport = scrollbar.previousElementSibling;
      const width = viewport.scrollWidth;
      scrollbar.hidden = width <= viewport.clientWidth;
      if (scrollbar.hidden) continue;

      const inset = Math.max(0, card.getBoundingClientRect().bottom - windowBottom);
      scrollbar.style.bottom = `${inset}px`;
      scrollbar.firstElementChild.style.width = `${width}px`;
      scrollbar.scrollLeft = viewport.scrollLeft;
    }
  }

  function schedule() {
    if (frame === undefined) frame = requestAnimationFrame(update);
  }

  const observer = new ResizeObserver(schedule);
  observer.observe(list);
  window.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('resize', schedule);
  document.fonts.ready.then(schedule);
  return schedule;
}
