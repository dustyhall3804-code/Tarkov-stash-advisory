window.toast.on(({ text, kind }) => {
  document.getElementById('text').textContent = text;
  document.getElementById('box').className = `box ${kind || 'ok'}`;
});
