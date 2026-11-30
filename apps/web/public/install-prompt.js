// Runs as a plain script in <head> before the app bundle. Chrome can fire
// beforeinstallprompt as soon as the page is installable, sometimes before the
// deferred React bundle has executed, so the event is captured here first and
// handed to the app through a window property and a custom event.
(function () {
  var KEY = "__tetralatticeInstallPrompt";
  var CHANGE_EVENT = "tetralattice:install-prompt-change";

  function announce() {
    window.dispatchEvent(new Event(CHANGE_EVENT));
  }

  window.addEventListener("beforeinstallprompt", function (event) {
    // Keep Chrome's mini-infobar out of the way; the menu offers the prompt.
    event.preventDefault();
    window[KEY] = event;
    announce();
  });

  window.addEventListener("appinstalled", function () {
    window[KEY] = null;
    announce();
  });
})();
