// Runs only on the portal: passes the form someone pressed "Fill form" on to
// the extension, and lets the page know the extension is installed.
document.documentElement.dataset.hypheningFill = '1';

window.addEventListener('message', (event) => {
  if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'hyphening-fill') return;
  chrome.runtime.sendMessage({ type: 'pack', pack: event.data.pack });
});
