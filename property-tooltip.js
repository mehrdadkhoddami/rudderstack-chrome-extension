function bindPropertyTooltip(list, tooltip) {
  const key = tooltip.querySelector('strong');
  const value = tooltip.querySelector('pre');
  let activeTarget;
  let showTimer;
  let dismissTimer;

  function hide(scope) {
    if (scope && !scope.contains(activeTarget)) return;
    clearTimeout(showTimer);
    clearTimeout(dismissTimer);
    activeTarget = null;
    if (tooltip.matches(':popover-open')) tooltip.hidePopover();
  }

  function show(target, keyOnly) {
    if (!target.isConnected) return;
    const row = target.closest('tr');
    key.textContent = row.querySelector('.property-key-text').textContent;
    value.hidden = keyOnly;
    if (!keyOnly) {
      const property = row.rsPropertyValue;
      value.textContent = typeof property === 'string' ? property : JSON.stringify(property, null, 2);
    }
    tooltip.showPopover();
    tooltip.scrollTop = 0;

    const gap = 8;
    const bounds = target.getBoundingClientRect();
    const { width, height } = tooltip.getBoundingClientRect();
    const left = Math.max(gap, Math.min(bounds.left, window.innerWidth - width - gap));
    const below = bounds.bottom;
    const top = below + height <= window.innerHeight - gap
      ? below
      : Math.max(gap, bounds.top - height);
    tooltip.style.left = `${left}px`;
    tooltip.style.top = `${top}px`;
  }

  function scheduleShow(event) {
    const target = event.target.closest('.property-key-text, .property-value-cell');
    if (!target) return;
    const keyOnly = target.matches('.property-key-text');
    if (keyOnly && target.scrollWidth <= target.clientWidth) return;
    clearTimeout(dismissTimer);
    if (target === activeTarget) return;

    hide();
    activeTarget = target;
    if (event.type === 'focusin') show(target, keyOnly);
    else showTimer = setTimeout(() => show(target, keyOnly), 300);
  }

  function scheduleHide(event) {
    if (!activeTarget || activeTarget.contains(event.relatedTarget) || tooltip.contains(event.relatedTarget)) return;
    if (!tooltip.matches(':popover-open')) {
      hide();
      return;
    }
    clearTimeout(dismissTimer);
    dismissTimer = setTimeout(hide, 160);
  }

  list.addEventListener('pointerover', scheduleShow);
  list.addEventListener('pointerout', scheduleHide);
  list.addEventListener('focusin', scheduleShow);
  list.addEventListener('focusout', scheduleHide);
  tooltip.addEventListener('pointerenter', () => clearTimeout(dismissTimer));
  tooltip.addEventListener('pointerleave', scheduleHide);
  window.addEventListener('resize', () => hide());
  window.addEventListener('scroll', event => {
    if (!tooltip.contains(event.target)) hide();
  }, true);
  return hide;
}
