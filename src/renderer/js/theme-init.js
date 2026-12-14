(function () {
  try {
    var saved = window.localStorage ? window.localStorage.getItem('jarvis.uiTheme') : null;
    var theme = saved === 'stark_gold' ? 'stark_gold' : 'titanium';
    document.documentElement.dataset.theme = theme;
  } catch (e) {
    document.documentElement.dataset.theme = 'titanium';
  }
})();
