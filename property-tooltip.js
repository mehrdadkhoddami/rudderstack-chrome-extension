function bindPropertyTooltip(list, tooltip) {
  const key = tooltip.querySelector('strong');
  const value = tooltip.querySelector('pre');
  let activeRow;
  let dismissTimer;

  function hide(scope) {
    if (scope && !scope.contains(activeRow)) return;
    clearTimeout(dismissTimer);
    activeRow = null;
    if (tooltip.matches(':popover-open')) tooltip.hidePopover();
  }

  function show(event) {
    const row = event.target.closest('.json-table tbody tr');
    if (!row) return;
    clearTimeout(dismissTimer);
    if (row === activeRow && tooltip.matches(':popover-open')) return;
    activeRow = row;

    key.textContent = row.cells[0].textContent;
    const property = row.rsPropertyValue;
    value.textContent = typeof property === 'string' ? property : JSON.stringify(property, null, 2);
    tooltip.showPopover();
    tooltip.scrollTop = 0;

    const gap = 8;
    const bounds = row.getBoundingClientRect();
    const { width, height } = tooltip.getBoundingClientRect();
    const left = Math.max(gap, Math.min(bounds.left, window.innerWidth - width - gap));
    const below = bounds.bottom + gap;
    const top = below + height <= window.innerHeight - gap
      ? below
      : Math.max(gap, bounds.top - height - gap);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function scheduleHide(event) {
    if (!activeRow || activeRow.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return;
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(hide, 160);
  }

  list.addEventListener('pointerover', show);
  list.addEventListener('pointerout', scheduleHide);
  list.addEventListener('focusin', show);
  list.addEventListener('focusout', scheduleHide);
  tooltip.addEventListener('pointerenter', () => clearTimeout(dismissTimer));
  tooltip.addEventListener('pointerleave', scheduleHide);
  window.addEventListener('resize', () => hide());
  window.addEventListener('scroll', event => {
    if (!tooltip.contains(event.target)) hide();
  }, true);
  return hide;
}
