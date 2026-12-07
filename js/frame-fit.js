// Fits the Canvas frame that embeds this page to the page's height.
//
// Canvas resizes any iframe on its own page that posts {subject: 'lti.frameResize', height}
// to it: see canvas-lms ui/shared/lti/jquery/subjects/lti.frameResize.ts, which falls back to
// finding the iframe whose window sent the message. So the frame grows when Run adds output,
// shrinks again on Reset, and fits each new page a student opens inside it. Outside a frame
// this script does nothing. Only a height is sent.
(function () {
  if (window.parent === window) return;
  document.documentElement.classList.add('in-frame');
  var last = 0, timer = 0;
  function contentHeight() {
    var bottom = 0;
    for (var i = 0; i < document.body.children.length; i++) {
      var el = document.body.children[i], cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.position === 'fixed') continue;
      bottom = Math.max(bottom, el.getBoundingClientRect().bottom + (parseFloat(cs.marginBottom) || 0));
    }
    return Math.ceil(bottom + window.scrollY);
  }
  function send() {
    timer = 0;
    var h = contentHeight();
    if (h > 0 && Math.abs(h - last) > 2) {
      last = h;
      window.parent.postMessage({ subject: 'lti.frameResize', height: h }, '*');
    }
  }
  // setTimeout, not requestAnimationFrame: browsers pause animation frames in a frame that is
  // scrolled out of view, and the height must still be sent.
  function schedule() { if (!timer) timer = setTimeout(send, 60); }
  function start() {
    var ro = new ResizeObserver(schedule);
    ro.observe(document.body);
    for (var i = 0; i < document.body.children.length; i++) ro.observe(document.body.children[i]);
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
    window.addEventListener('load', schedule);
    schedule();
  }
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
})();
