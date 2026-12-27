// Some tracks live on another MIP 662 site. A track with "site": "fold-lab" in tracks.json is
// shown inside Fold Lab (its tool.html frames this page as ?in=fold-lab) and stays off this
// site's own pages. The lessons, the terminal and the saved progress are the same either way.

const params = new URLSearchParams(location.search);

export const host = params.get('in') === 'fold-lab' ? 'fold-lab' : null;

// Where links out of the frame go. Both sites sit side by side on the web and in serve.mjs.
export const HOST_HOME = '../fold-lab/index.html';

// Is this track shown on the page we're on?
export const belongsHere = (track) => (track.site ?? null) === host;

// Tells the page around the frame which step is showing, so it can keep its address in step
// and scroll back to the top.
export function tellHost() {
  if (!host || window.parent === window) return;
  window.parent.postMessage({ subject: 'linux-practice.route', hash: location.hash }, location.origin);
}
