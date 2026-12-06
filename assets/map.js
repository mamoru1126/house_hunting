/* 地図で見る：物件のあたり・最寄り駅・近くのスーパー */
(function () {
  'use strict';

  var H = window.HH;
  var esc = H.esc;
  var id = new URLSearchParams(window.location.search).get('id');
  var OVERPASS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
  var CACHE_PREFIX = 'house-hunting:supermarkets:';
  var CACHE_DAYS = 7;
  var AREA_RADIUS = 200;

  var els = {
    title: document.getElementById('title'),
    lede: document.getElementById('lede'),
    back: document.getElementById('back-link'),
    map: document.getElementById('map'),
    stations: document.getElementById('station-list'),
    listingSuper: document.getElementById('listing-super'),
    supers: document.getElementById('super-list'),
    actions: document.getElementById('map-actions'),
    note: document.getElementById('map-note')
  };

  /* ---------- 計算 ---------- */

  function dist(a, b) {
    var r = 6371000;
    var rad = Math.PI / 180;
    var dLat = (b[0] - a[0]) * rad;
    var dLng = (b[1] - a[1]) * rad;
    var s = Math.pow(Math.sin(dLat / 2), 2) + Math.cos(a[0] * rad) * Math.cos(b[0] * rad) * Math.pow(Math.sin(dLng / 2), 2);
    return 2 * r * Math.asin(Math.sqrt(s));
  }

  function meters(m) {
    return '約' + (Math.round(m / 10) * 10).toLocaleString('ja-JP') + 'm';
  }

  function nearestPoint(points, from) {
    var best = null;
    (points || []).forEach(function (pt) {
      var d = dist(from, pt);
      if (!best || d < best.d) best = { pt: pt, d: d };
    });
    return best;
  }

  function norm(s) {
    return String(s || '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
  }

  function matchesListed(osmName, listedNames) {
    var o = norm(osmName);
    return listedNames.some(function (n) {
      var parts = String(n).normalize('NFKC').split(/\s+/).filter(Boolean);
      if (!parts.length) return false;
      var brand = norm(parts[0]).replace(/^スーパー/, '');
      var branch = parts.length > 1 ? norm(parts[parts.length - 1]).replace(/店$/, '') : '';
      return brand && o.indexOf(brand) !== -1 && (!branch || o.indexOf(branch) !== -1);
    });
  }

  function dirUrl(origin, dest) {
    return 'https://www.google.com/maps/dir/?api=1&origin=' + encodeURIComponent(origin) +
      '&destination=' + dest[0] + ',' + dest[1] + '&travelmode=walking';
  }

  /* ---------- スーパー（OpenStreetMap） ---------- */

  function fetchSupermarkets(center) {
    var cached = H.readStore(CACHE_PREFIX + id);
    if (cached && cached.items && Date.now() - cached.at < CACHE_DAYS * 864e5) return Promise.resolve(cached.items);
    var q = '[out:json][timeout:20];nwr["shop"="supermarket"](around:900,' + center[0] + ',' + center[1] + ');out center tags 60;';

    function attempt(i) {
      if (i >= OVERPASS.length) return Promise.reject(new Error('overpass'));
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? window.setTimeout(function () { ctrl.abort(); }, 15000) : null;
      return fetch(OVERPASS[i], {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: 'data=' + encodeURIComponent(q),
        signal: ctrl ? ctrl.signal : undefined
      })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.json();
        })
        .then(function (json) {
          window.clearTimeout(timer);
          var items = (json.elements || []).map(function (e) {
            var t = e.tags || {};
            return {
              name: t.name || t.brand || 'スーパー（名前の登録なし）',
              lat: e.lat != null ? e.lat : (e.center && e.center.lat),
              lng: e.lon != null ? e.lon : (e.center && e.center.lon)
            };
          }).filter(function (s) { return s.lat != null && s.lng != null; });
          H.writeStore(CACHE_PREFIX + id, { at: Date.now(), items: items });
          return items;
        })
        .catch(function () {
          window.clearTimeout(timer);
          return attempt(i + 1);
        });
    }
    return attempt(0);
  }

  /* ---------- 地図 ---------- */

  function pinIcon(cls, text) {
    return window.L.divIcon({
      className: 'pin-wrap',
      html: '<span class="pin ' + cls + '">' + text + '</span>',
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -16]
    });
  }

  function inkColor() {
    return getComputedStyle(document.documentElement).getPropertyValue('--ink').trim() || '#1D2B4F';
  }

  function showError(msg) {
    els.lede.textContent = msg;
    els.map.hidden = true;
  }

  Promise.all([H.fetchJSON('data/properties.json'), H.fetchJSON('data/places.json')])
    .then(function (res) {
      var data = res[0];
      var places = res[1];
      var p = (data.properties || []).filter(function (x) { return x.id === id; })[0];
      if (!p) {
        showError('この物件は見つかりませんでした。物件の一覧から選び直してください。');
        return;
      }
      els.back.href = 'properties.html#p-' + encodeURIComponent(p.id);
      els.title.textContent = p.name + ' ' + p.unit;
      document.title = p.name + 'の地図｜中央線・京阪沿線の部屋さがし';

      var geo = (places.properties || {})[id];
      if (!geo) {
        showError('この物件の位置はまだ登録されていません。');
        return;
      }
      var home = [geo.lat, geo.lng];
      var origin = p.nameNote ? p.address : p.address + ' ' + p.name;
      els.lede.textContent = '物件の位置は、掲載の住所（' + geo.area + '）の中心あたりです。正確な場所は掲載元で確認してください。';

      /* 駅：候補駅＋地図上でいちばん近い駅 */
      var stations = [];
      (p.near || []).forEach(function (n) {
        var best = nearestPoint(places.stations[n.station], home);
        if (best) stations.push({ name: n.station, pt: best.pt, d: best.d, walk: n.walk, line: n.line, target: true });
      });
      var overall = null;
      Object.keys(places.stations || {}).forEach(function (name) {
        var best = nearestPoint(places.stations[name], home);
        if (best && (!overall || best.d < overall.d)) overall = { name: name, pt: best.pt, d: best.d };
      });
      if (overall && !stations.some(function (s) { return s.name === overall.name; })) {
        stations.push({ name: overall.name, pt: overall.pt, d: overall.d, target: false });
      }
      stations.sort(function (a, b) { return a.d - b.d; });

      els.stations.innerHTML = stations.map(function (s) {
        var listed = s.target
          ? '掲載では徒歩' + s.walk + '分' + (s.line ? '（' + esc(s.line) + '）' : '')
          : '候補駅ではないが、いちばん近い駅';
        return '<li><p class="near-name">' + esc(s.name) + '駅</p>' +
          '<p class="near-meta">' + listed + '。地図上は物件のあたりから直線で' + meters(s.d) + '</p>' +
          '<a class="linkish" href="' + dirUrl(origin, s.pt) + '" target="_blank" rel="noopener">Googleマップで道順を見る</a></li>';
      }).join('');

      var listedNames = (p.supermarkets || []).map(function (s) { return s.name; }).filter(Boolean);
      var listedText = (p.supermarkets || []).filter(function (s) { return s.m != null; }).map(function (s) {
        return (s.name || '店名の記載なし') + ' ' + s.m + 'm';
      });
      els.listingSuper.textContent = listedText.length
        ? '掲載に書かれているスーパー：' + listedText.join('、')
        : (p.supermarketNote || '掲載にスーパーの記載はありません。');

      els.actions.innerHTML =
        '<a class="btn primary" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(origin) + '" target="_blank" rel="noopener">Googleマップで場所を見る</a>' +
        '<a class="btn" href="' + esc(p.url) + '" target="_blank" rel="noopener">掲載ページを見る</a>';
      els.note.textContent = '距離は地図上の直線距離です。実際に歩く距離はもう少し長くなります。';

      /* 地図 */
      var map = null;
      var bounds = null;
      if (window.L) {
        map = window.L.map('map', { scrollWheelZoom: false });
        window.L.tileLayer('https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png', {
          maxZoom: 18,
          attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener">地理院タイル</a>'
        }).addTo(map);
        window.L.circle(home, { radius: AREA_RADIUS, color: inkColor(), weight: 1, opacity: 0.6, fillOpacity: 0.08 }).addTo(map);
        window.L.marker(home, { icon: pinIcon('home', '家'), title: p.name, zIndexOffset: 1000 }).addTo(map)
          .bindPopup('<strong>' + esc(p.name) + '</strong><br>' + esc(geo.area) + 'のあたり');
        stations.forEach(function (s) {
          window.L.marker(s.pt, { icon: pinIcon('station', '駅'), title: s.name + '駅' }).addTo(map)
            .bindPopup('<strong>' + esc(s.name) + '駅</strong><br>直線で' + meters(s.d));
        });
        bounds = window.L.latLngBounds([home].concat(stations.map(function (s) { return s.pt; })));
        map.fitBounds(bounds, { padding: [36, 36], maxZoom: 17 });
      } else {
        els.map.innerHTML = '<p class="map-fallback">地図を読み込めませんでした。下のリストと Googleマップのリンクを使ってください。</p>';
      }

      /* スーパー */
      fetchSupermarkets(home)
        .then(function (items) {
          items.forEach(function (s) {
            s.d = dist(home, [s.lat, s.lng]);
            s.listed = matchesListed(s.name, listedNames);
          });
          items.sort(function (a, b) { return a.d - b.d; });
          var top = items.slice(0, 4);
          items.forEach(function (s) { if (s.listed && top.indexOf(s) === -1) top.push(s); });
          if (!top.length) {
            els.supers.innerHTML = '<li class="muted">地図データでは、このあたりから900m以内にスーパーが見つかりませんでした。</li>';
            return;
          }
          els.supers.innerHTML = top.map(function (s) {
            return '<li><p class="near-name">' + esc(s.name) + (s.listed ? '<span class="tag">掲載のお店</span>' : '') + '</p>' +
              '<p class="near-meta">物件のあたりから直線で' + meters(s.d) + '（徒歩約' + H.walkFromMeters(s.d) + '分）</p>' +
              '<a class="linkish" href="' + dirUrl(origin, [s.lat, s.lng]) + '" target="_blank" rel="noopener">Googleマップで道順を見る</a></li>';
          }).join('');
          if (map) {
            top.forEach(function (s) {
              window.L.marker([s.lat, s.lng], { icon: pinIcon('market' + (s.listed ? ' listed' : ''), '買'), title: s.name }).addTo(map)
                .bindPopup('<strong>' + esc(s.name) + '</strong><br>直線で' + meters(s.d));
            });
            bounds.extend([top[0].lat, top[0].lng]);
            map.fitBounds(bounds, { padding: [36, 36], maxZoom: 17 });
          }
        })
        .catch(function () {
          els.supers.innerHTML = '<li class="muted">地図データからスーパーを読み込めませんでした。時間をおいてページを再読み込みしてください。</li>';
        });
    })
    .catch(function () {
      showError('データを読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。');
    });
})();
