(() => {
  const url = (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/api/presence';
  let ws, tries = 0, beat = 0;
  const connect = () => {
    ws = new WebSocket(url);
    ws.onopen = () => { tries = 0; beat = setInterval(() => ws.readyState === 1 && ws.send('p'), 25000); };
    ws.onclose = () => { clearInterval(beat); setTimeout(connect, Math.min(30000, 1000 * 2 ** tries++)); };
  };
  connect();
  addEventListener('pagehide', () => { try { ws.close(); } catch {} });
})();