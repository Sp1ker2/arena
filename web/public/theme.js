// Before the first paint, so a saved theme does not flash.
try {
  const saved = localStorage.getItem('arena-theme')
  if (saved === 'dark' || saved === 'light') document.documentElement.dataset.theme = saved
} catch {}
