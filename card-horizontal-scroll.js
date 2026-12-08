// Keep the bottom scrollbar in sync with the expanded card in view.
function bindCardScrollbar(list, toolbar, scrollbar) {
  const spacer = scrollbar.firstElementChild;
  let active;
  let preferred;
  let frame;

  function update() {
    frame = undefined;
    if (!preferred?.isConnected) preferred = null;
    const top = Math.max(0, toolbar.getBoundingClientRect().bottom);
    const bottom = window.innerHeight;
    let best;
    let largestOverlap = 0;
    for (const details of list.querySelectorAll('.item:not(.hidden) > .value-container.expanded')) {
      if (details.scrollWidth <= details.clientWidth) continue;

      const bounds = details.getBoundingClientRect();
      const overlap = Math.min(bounds.bottom, bottom) - Math.max(bounds.top, top);
      if (overlap <= 0) continue;
      if (details === preferred) {
        best = details;
        break;
      }
      if (overlap > largestOverlap) {
        best = details;
        largestOverlap = overlap;
      }
    }

    active = best;
    scrollbar.hidden = !active;
    if (!active) return;

    const scrollRange = active.scrollWidth - active.clientWidth;
    spacer.style.width = `${scrollbar.clientWidth + scrollRange}px`;
    scrollbar.scrollLeft = active.scrollLeft;
    const title = active.closest('.item').querySelector('.subtitle').textContent;
    scrollbar.setAttribute('aria-label', `Scroll ${title} details horizontally`);
  }

  function scheduleRefresh(details) {
    if (details) preferred = details;
    if (frame === undefined) frame = requestAnimationFrame(update);
  }

  scrollbar.addEventListener('scroll', () => {
    if (active) active.scrollLeft = scrollbar.scrollLeft;
  }, { passive: true });

  list.addEventListener('scroll', event => {
    if (!event.target.matches('.value-container.expanded')) return;
    if (event.target === active) scrollbar.scrollLeft = active.scrollLeft;
    else scheduleRefresh(event.target);
  }, { capture: true, passive: true });

  function preferInteractedCard(event) {
    const details = event.target.closest('.item')?.querySelector('.value-container.expanded');
    if (details) scheduleRefresh(details);
  }

  list.addEventListener('pointerdown', preferInteractedCard);
  list.addEventListener('focusin', preferInteractedCard);
  window.addEventListener('scroll', () => scheduleRefresh(), { passive: true });
  window.addEventListener('resize', () => scheduleRefresh());
  const observer = new ResizeObserver(() => scheduleRefresh());
  observer.observe(list);
  observer.observe(toolbar);

  return scheduleRefresh;
}
