/* トップ：物件と条件のあらまし */
(function () {
  'use strict';

  var H = window.HH;
  var props = document.getElementById('door-props');
  var conds = document.getElementById('door-conds');

  Promise.all([H.fetchJSON('data/properties.json'), H.loadConditions()])
    .then(function (res) {
      var data = res[0];
      var cond = res[1].data;
      document.getElementById('banner').innerHTML = H.conditionBanner(res[1].source);

      var list = data.properties
        .filter(function (p) { return H.propertyVisible(p, cond); })
        .map(function (p) { return H.evaluate(p, cond); });
      var clear = list.filter(function (e) { return e.group === 'clear'; }).length;
      var one = list.filter(function (e) { return e.group === 'one'; }).length;
      props.textContent = '候補' + list.length + '件。条件を全部満たすのが' + clear + '件、あと1つの部屋が' + one + '件（' +
        H.dateText(data.checkedAt) + 'に確認）';

      var stations = H.candidateStations(cond).length;
      var musts = (cond.mustHaves || []).length;
      conds.textContent = '譲れない条件' + musts + 'つ、候補駅' + stations + '駅、予算は' + H.describeBudget(cond.budget).replace(/（.*）$/, '');

      document.getElementById('footnote').textContent = '条件の最終更新：' + H.dateTimeText(cond.updatedAt) +
        '。物件の掲載は' + H.dateText(data.checkedAt) + 'に確認したものです。';
    })
    .catch(function () {
      props.textContent = 'データを読み込めませんでした。ページを再読み込みしてください。';
      conds.textContent = '';
    });
})();
