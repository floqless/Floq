// Runs only in the unprivileged child page. Arguments are JSON data, never code.
([action, index, text]) => {
  const nodes = [...document.querySelectorAll('a[href],button,input,textarea,select,[role=button],[contenteditable=true]')]
    .filter(e => e.getClientRects().length && getComputedStyle(e).visibility === 'visible' && !e.disabled)
    .slice(0, 150);
  if (action === 'read') {
    const items = nodes.map((e, i) => [i + 1, e.tagName, e.type,
      (e.getAttribute('aria-label') || e.placeholder || e.innerText || e.title || e.name || '').slice(0, 80)].join(' '));
    return [location.origin + location.pathname, document.title, ...items, document.body.innerText.slice(0, 7000)].join('\n').slice(0, 15000);
  }
  if (action === 'scroll') {
    scrollBy(0, (index === 'up' ? -1 : 1) * innerHeight * 0.8);
    return 'Scrolled';
  }
  const el = nodes[Number(index) - 1];
  if (!el) return 'Read the page first and choose a listed number';
  if (['password', 'file'].includes(el.type)) return 'This field requires the user';
  el.scrollIntoView({ block: 'center' });
  if (action === 'click') { el.click(); return 'Clicked'; }
  if (action === 'fill' && typeof text === 'string') {
    if (el.isContentEditable) el.textContent = text;
    else if (el.matches('input,textarea,select') && !el.readOnly) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, text);
    } else return 'Not an editable field';
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return 'Filled';
  }
  if (action === 'enter') {
    if (el.form) el.form.requestSubmit();
    else el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    return 'Enter sent';
  }
  return 'Unknown action';
}
