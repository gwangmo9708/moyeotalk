// Keep the list under the pointer stable even if a message arrives during a drag.
export function bindRoomOrder(list, { save, redraw }) {
  let drag = null;
  let frame;
  const items = () => [...list.querySelectorAll('.room-item')];
  const ids = () => items().map(row => row.dataset.roomId);

  list.addEventListener('keydown', e => {
    if (!e.altKey || !['ArrowUp', 'ArrowDown'].includes(e.key) || drag) return;
    const row = e.target.closest('.room-item');
    if (!row) return;
    e.preventDefault();
    const order = ids();
    const index = order.indexOf(row.dataset.roomId);
    const next = index + (e.key === 'ArrowUp' ? -1 : 1);
    if (next < 0 || next >= order.length) return;
    [order[index], order[next]] = [order[next], order[index]];
    save(order);
  });

  list.addEventListener('pointerdown', e => {
    const row = e.target.closest('.room-item');
    if (!row || !e.isPrimary || e.button !== 0 || drag || list.children.length < 2) return;
    // Touch users can still scroll the list by swiping anywhere outside the grip.
    if (e.pointerType === 'touch' && !e.target.closest('.room-grip')) return;
    row.setPointerCapture(e.pointerId);
    const rect = row.getBoundingClientRect();
    drag = { row, pointer: e.pointerId, start: e.clientY, offset: e.clientY - rect.top };
  });

  function position() {
    const box = list.getBoundingClientRect();
    const { x, y, ghost, row, offset } = drag;
    ghost.style.top = (y - offset) + 'px';
    const inside = x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
    list.querySelector('[data-drop]')?.removeAttribute('data-drop');
    drag.order = null;
    if (!inside) return;

    const speed = y < box.top + 28 ? -8 : y > box.bottom - 28 ? 8 : 0;
    if (speed) {
      const before = list.scrollTop;
      list.scrollTop += speed;
      if (before !== list.scrollTop) frame = requestAnimationFrame(position);
    }
    const rows = items().filter(item => item !== row);
    const below = rows.find(item => {
      const rect = item.getBoundingClientRect();
      return y < rect.top + rect.height / 2;
    });
    const index = below ? rows.indexOf(below) : rows.length;
    if (index === items().indexOf(row)) return;
    const target = below ?? rows.at(-1);
    target.dataset.drop = below ? 'before' : 'after';
    rows.splice(index, 0, row);
    drag.order = rows.map(item => item.dataset.roomId);
  }

  list.addEventListener('pointermove', e => {
    if (drag?.pointer !== e.pointerId) return;
    if (!drag.ghost) {
      if (Math.abs(e.clientY - drag.start) < 5) return;
      const rect = drag.row.getBoundingClientRect();
      const ghost = drag.ghost = drag.row.cloneNode(true);
      ghost.classList.add('floating');
      ghost.inert = true;
      ghost.style.width = rect.width + 'px';
      ghost.style.left = rect.left + 'px';
      document.body.append(ghost);
      drag.row.classList.add('moving');
      list.classList.add('reordering');
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
    cancelAnimationFrame(frame);
    position();
  });

  function finish(commit) {
    if (!drag) return;
    const { ghost, order } = drag;
    drag = null;
    cancelAnimationFrame(frame);
    if (!ghost) return;
    ghost.remove();
    list.classList.remove('reordering');
    // Replace the dragged button before the browser dispatches a click.
    redraw();
    if (commit && order) save(order);
  }
  list.addEventListener('pointerup', e => {
    if (drag?.pointer === e.pointerId) finish(true);
  });
  list.addEventListener('lostpointercapture', e => {
    if (drag?.pointer === e.pointerId) finish(false);
  });
  window.addEventListener('blur', () => finish(false));
  window.addEventListener('keydown', e => { if (e.key === 'Escape') finish(false); });
  return () => Boolean(drag?.ghost);
}
