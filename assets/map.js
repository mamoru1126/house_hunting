/* 地図で見る：物件のあたり・最寄り駅・近くのスーパー・徒歩の時間 */
(function () {
  'use strict';

  var H = window.HH;
  var esc = H.esc;
  var id = new URLSearchParams(window.location.search).get('id');

  /* Google のキー（mamoru1126.github.io/house_hunting/ からだけ使えるよう制限済み） */
  var MAPS_KEY = 'AIzaSyBESZMYLv2SxrDbOtKz5w77tgRLmBOb0G8';
  var OVERPASS = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ];
  var OSM_CACHE = 'house-hunting:osm-supermarkets:';
  var SEARCH_RADIUS = 900;
  var AREA_RADIUS = 200;
  var DETOUR = 1.3;

  var els = {
    title: document.getElementById('title'),
    lede: document.getElementById('lede'),
    back: document.getElementById('back-link'),
    map: document.getElementById('map'),
    stations: document.getElementById('station-list'),
    listingSuper: document.getElementById('listing-super'),
    supers: document.getElementById('super-list'),
    actions: document.getElementById('map-actions'),
    note: document.getElementById('map-note'),
    source: document.getElementById('map-source')
  };

  /* うまくいかなかった理由を画面に残す */
  function diag(label, err) {
    var box = document.getElementById('diag');
    var list = document.getElementById('diag-list');
    if (!box || !list) return;
    var msg = err && (err.message || String(err));
    var li = document.createElement('li');
    li.textContent = label + '：' + (msg || '不明なエラー');
    list.appendChild(li);
    box.hidden = false;
    if (window.console) console.warn('[house-hunting]', label, err);
  }

  /* ---------- 計算と書式 ---------- */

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

  function matchesListed(name, listedNames) {
    var o = norm(name);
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

  /* 徒歩の時間：Google の徒歩ルートが取れたらそれ、取れなければ直線距離からの目安 */
  function walkText(item) {
    if (item.route) {
      return '徒歩約' + item.route.min + '分（Googleの徒歩ルートで' + meters(item.route.m) + '）';
    }
    return '徒歩約' + Math.max(1, Math.round(item.d * DETOUR / 80)) + '分（直線' + meters(item.d) + 'からの目安）';
  }

  function walkShort(item) {
    var min = item.route ? item.route.min : Math.max(1, Math.round(item.d * DETOUR / 80));
    return '徒歩約' + min + '分';
  }

  /* ---------- Google マップ ---------- */

  function loadGoogleMaps() {
    return new Promise(function (resolve, reject) {
      if (window.google && window.google.maps) { resolve(window.google.maps); return; }
      window.__hhMapsReady = function () { resolve(window.google.maps); };
      window.gm_authFailure = function () { reject(new Error('auth')); };
      var s = document.createElement('script');
      s.src = 'https://maps.googleapis.com/maps/api/js?key=' + MAPS_KEY +
        '&callback=__hhMapsReady&language=ja&region=JP&loading=async';
      s.async = true;
      s.onerror = function () { reject(new Error('load')); };
      document.head.appendChild(s);
    });
  }

  function makePinClass(gm) {
    function Pin(pos, cls, text, title, z, onClick) {
      this.pos = new gm.LatLng(pos[0], pos[1]);
      this.cls = cls;
      this.text = text;
      this.title = title;
      this.z = z;
      this.onClick = onClick;
    }
    Pin.prototype = new gm.OverlayView();
    Pin.prototype.onAdd = function () {
      var el = document.createElement('button');
      var self = this;
      el.type = 'button';
      el.className = 'pin gpin ' + this.cls;
      el.textContent = this.text;
      el.title = this.title;
      el.setAttribute('aria-label', this.title);
      el.style.zIndex = String(this.z);
      el.addEventListener('click', function (ev) {
        ev.stopPropagation();
        if (self.onClick) self.onClick();
      });
      this.el = el;
      this.getPanes().overlayMouseTarget.appendChild(el);
    };
    Pin.prototype.draw = function () {
      var pt = this.getProjection().fromLatLngToDivPixel(this.pos);
      if (pt) {
        this.el.style.left = pt.x + 'px';
        this.el.style.top = pt.y + 'px';
      }
    };
    Pin.prototype.onRemove = function () {
      if (this.el && this.el.parentNode) this.el.parentNode.removeChild(this.el);
    };
    return Pin;
  }

  function GMap(gm, center) {
    this.gm = gm;
    this.map = new gm.Map(els.map, {
      center: { lat: center[0], lng: center[1] },
      zoom: 16,
      mapTypeControl: false,
      streetViewControl: false,
      fullscreenControl: true,
      clickableIcons: false,
      gestureHandling: 'cooperative'
    });
    this.Pin = makePinClass(gm);
    this.info = new gm.InfoWindow();
    this.bounds = new gm.LatLngBounds();
  }

  /* html は文字列か、開いたときに中身を作る関数 */
  GMap.prototype.pin = function (pos, cls, text, title, html, z) {
    var self = this;
    var pin = new this.Pin(pos, cls, text, title, z || 1, function () {
      self.info.setContent(typeof html === 'function' ? html() : html);
      self.info.setPosition({ lat: pos[0], lng: pos[1] });
      self.info.open({ map: self.map });
    });
    pin.setMap(this.map);
    this.bounds.extend({ lat: pos[0], lng: pos[1] });
  };

  GMap.prototype.circle = function (pos, radius) {
    new this.gm.Circle({
      map: this.map,
      center: { lat: pos[0], lng: pos[1] },
      radius: radius,
      strokeColor: '#1D2B4F',
      strokeOpacity: 0.6,
      strokeWeight: 1,
      fillColor: '#1D2B4F',
      fillOpacity: 0.08,
      clickable: false
    });
  };

  GMap.prototype.fit = function () {
    var map = this.map;
    map.fitBounds(this.bounds, 48);
    this.gm.event.addListenerOnce(map, 'idle', function () {
      if (map.getZoom() > 17) map.setZoom(17);
    });
  };

  /* ---------- スーパーを探す ---------- */

  /* 載せるのはスーパーのチェーン店だけ（店名で判定） */
  var CHAINS = [
    'ライフ', '万代', 'コノミヤ', 'イオン', 'マックスバリュ', 'ダイエー', 'グルメシティ', 'フーディアム',
    'フレスコ', '業務スーパー', '成城石井', 'KOHYO', 'コーヨー', '光洋', '阪急オアシス', '関西スーパー',
    'スーパー玉出', 'イズミヤ', 'デイリーカナート', 'ピーコック', '平和堂', 'サンディ', 'ラ・ムー',
    '西友', 'オーケー', 'ロピア', 'トップワールド', '生鮮館なかやま', 'サボイ', '食品館アプロ', 'スーパーサンコー', 'まいばすけっと', 'デイリーマート', 'MaxValu', 'AEON', 'LIFE'
  ];
  function isChain(name) {
    var n = String(name || '').normalize('NFKC');
    return CHAINS.some(function (c) { return n.indexOf(c.normalize('NFKC')) !== -1; });
  }

  /* Google の店舗データ（Places API (New)）：「食料品店」の分類で探す */
  function supermarketsFromGoogle(gm, home) {
    return gm.importLibrary('places').then(function (lib) {
      return lib.Place.searchNearby({
        fields: ['id', 'displayName', 'location'],
        locationRestriction: { center: { lat: home[0], lng: home[1] }, radius: SEARCH_RADIUS },
        includedTypes: ['grocery_store'],
        maxResultCount: 20,
        rankPreference: lib.SearchNearbyRankPreference.DISTANCE,
        language: 'ja',
        region: 'jp'
      });
    }).then(function (res) {
      var list = (res.places || []).filter(function (pl) {
        return isChain(pl.displayName);
      }).map(function (pl) {
        return { name: pl.displayName, lat: pl.location.lat(), lng: pl.location.lng() };
      });
      if (!list.length) throw new Error('empty');
      return { items: list, source: 'google' };
    });
  }

  /* OpenStreetMap（Google で取れないときの予備） */
  function supermarketsFromOsm(home) {
    var cached = H.readStore(OSM_CACHE + id);
    if (cached && cached.items && cached.items.length && Date.now() - cached.at < 7 * 864e5) {
      return Promise.resolve({ items: cached.items, source: 'osm' });
    }
    var q = '[out:json][timeout:20];nwr["shop"="supermarket"](around:' + SEARCH_RADIUS + ',' + home[0] + ',' + home[1] + ');out center tags;';

    function attempt(i) {
      if (i >= OVERPASS.length) return Promise.reject(new Error('osm'));
      var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      var timer = ctrl ? window.setTimeout(function () { ctrl.abort(); }, 12000) : null;
      return fetch(OVERPASS[i] + '?data=' + encodeURIComponent(q), { signal: ctrl ? ctrl.signal : undefined })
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
          }).filter(function (s) { return s.lat != null && s.lng != null && isChain(s.name); });
          if (items.length) H.writeStore(OSM_CACHE + id, { at: Date.now(), items: items });
          return { items: items, source: 'osm' };
        })
        .catch(function (err) {
          window.clearTimeout(timer);
          diag('OpenStreetMap（' + OVERPASS[i].split('/')[2] + '）', err);
          return attempt(i + 1);
        });
    }
    return attempt(0);
  }

  /* 例外の買い物先（data/extra_stores.json。キューズモールなど、食料品店の検索に出てこない場所） */
  function extraStores(home) {
    return fetch('data/extra_stores.json', { cache: 'no-cache' })
      .then(function (res) { return res.ok ? res.json() : {}; })
      .catch(function () { return {}; })
      .then(function (json) {
        return (json.stores || []).filter(function (s) {
          return dist(home, [s.lat, s.lng]) <= SEARCH_RADIUS;
        }).map(function (s) {
          return { name: s.name, lat: s.lat, lng: s.lng, extra: true };
        });
      });
  }

  function findSupermarkets(gm, home) {
    var first = gm ? supermarketsFromGoogle(gm, home) : Promise.reject(new Error('Google マップが読み込めていません'));
    var main = first.catch(function (err) {
      diag('Google のスーパー検索（Places API）', err && err.message === 'empty' ? new Error('900m以内にチェーンのスーパーなし') : err);
      return supermarketsFromOsm(home);
    });
    return Promise.all([
      main.catch(function (err) { return { items: [], source: '', error: err }; }),
      extraStores(home)
    ]).then(function (r) {
      if (r[0].error && !r[1].length) throw r[0].error;
      return { items: r[0].items.concat(r[1]), source: r[0].source };
    });
  }

  /* ---------- 徒歩の時間（Routes API） ---------- */

  function walkingRoutes(home, dests) {
    if (!dests.length) return Promise.resolve([]);
    var latLng = function (p) { return { waypoint: { location: { latLng: { latitude: p[0], longitude: p[1] } } } }; };
    return fetch('https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix', {
      method: 'POST',
      referrerPolicy: 'no-referrer-when-downgrade',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': MAPS_KEY,
        'X-Goog-FieldMask': 'originIndex,destinationIndex,duration,distanceMeters,condition'
      },
      body: JSON.stringify({
        origins: [latLng(home)],
        destinations: dests.map(latLng),
        travelMode: 'WALK',
        languageCode: 'ja'
      })
    })
      .then(function (res) {
        if (res.ok) return res.json();
        return res.text().then(function (t) {
          var m = '';
          try { m = JSON.parse(t).error.message; } catch (e) { m = t.slice(0, 200); }
          throw new Error('HTTP ' + res.status + ' ' + m);
        });
      })
      .then(function (rows) {
        var out = [];
        (Array.isArray(rows) ? rows : []).forEach(function (r) {
          if (r.condition === 'ROUTE_EXISTS' && r.duration && r.destinationIndex != null) {
            out[r.destinationIndex] = {
              min: Math.max(1, Math.round(parseInt(r.duration, 10) / 60)),
              m: r.distanceMeters || 0
            };
          }
        });
        if (!out.length) throw new Error('no routes');
        return out;
      });
  }

  /* ---------- 画面 ---------- */

  function showError(msg) {
    els.lede.textContent = msg;
    els.map.hidden = true;
  }

  Promise.all([H.fetchJSON('data/properties.json'), H.fetchJSON('data/places.json'), H.loadManual()])
    .then(function (res) {
      var data = H.applyManual(res[0], res[2]);
      var places = res[1];
      var p = (data.properties || []).filter(function (x) { return x.id === id; })[0];
      if (!p) {
        showError('この物件は見つかりませんでした。物件の一覧から選び直してください。');
        return;
      }
      els.back.href = 'properties.html' + ((p.near || [])[0] ? '?station=' + encodeURIComponent(p.near[0].station) : '') + '#p-' + encodeURIComponent(p.id);
      els.title.textContent = p.name + ' ' + p.unit;
      document.title = p.name + 'の地図｜中央線・京阪沿線の部屋さがし';

      var geo = (places.properties || {})[id];
      if (!geo) {
        showError(p._manual ? '手入力の物件の位置は、次の朝の自動更新で住所から登録されます。' : 'この物件の位置はまだ登録されていません。');
        return;
      }
      var home = [geo.lat, geo.lng];
      var origin = p.nameNote ? p.address : p.address + ' ' + p.name;
      els.lede.textContent = '物件の位置は、掲載の住所（' + geo.area + '）の中心あたりです。徒歩の時間もここから測っているので目安として見てください。';

      /* 駅：候補駅＋いちばん近い駅 */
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

      var supers = null;
      var superSource = '';

      function renderStations() {
        els.stations.innerHTML = stations.map(function (s) {
          var listed = s.target
            ? '掲載の表記は徒歩' + s.walk + '分' + (s.line ? '（' + esc(s.line) + '）' : '')
            : '候補駅ではないけれど、いちばん近い駅';
          return '<li><p class="near-name">' + esc(s.name) + '駅<span class="walk">' + walkShort(s) + '</span></p>' +
            '<p class="near-meta">' + walkText(s) + '。' + listed + '</p>' +
            '<a class="linkish" href="' + dirUrl(origin, s.pt) + '" target="_blank" rel="noopener">Googleマップで道順を見る</a></li>';
        }).join('');
      }

      function renderSupers() {
        if (!supers) return;
        if (!supers.length) {
          els.supers.innerHTML = '<li class="muted">このあたりから' + SEARCH_RADIUS + 'm以内にスーパーが見つかりませんでした。</li>';
          return;
        }
        els.supers.innerHTML = supers.map(function (s) {
          return '<li><p class="near-name">' + esc(s.name) + '<span class="walk">' + walkShort(s) + '</span>' +
            (s.listed ? '<span class="tag">掲載のお店</span>' : '') + (s.extra ? '<span class="tag">買い物先として追加</span>' : '') + '</p>' +
            '<p class="near-meta">' + walkText(s) + '</p>' +
            '<a class="linkish" href="' + dirUrl(origin, [s.lat, s.lng]) + '" target="_blank" rel="noopener">Googleマップで道順を見る</a></li>';
        }).join('');
        els.source.textContent = superSource === 'google'
          ? 'スーパーは Google の店舗情報（食料品店）のうち、チェーン店だけを近い順に出しています。'
          : 'スーパーは OpenStreetMap の登録から出しています（登録されていないお店は出ません）。';
      }

      renderStations();

      var listedNames = (p.supermarkets || []).filter(function (s) { return !s.extra && !s.map; }).map(function (s) { return s.name; }).filter(Boolean);
      var listedText = (p.supermarkets || []).filter(function (s) { return s.m != null && !s.extra && !s.map; }).map(function (s) {
        return (s.name || '店名の記載なし') + ' ' + s.m + 'm';
      });
      els.listingSuper.textContent = listedText.length
        ? '掲載に書かれているスーパー：' + listedText.join('、')
        : (p.supermarketNote || '掲載にスーパーの記載はありません。');

      els.actions.innerHTML =
        '<a class="btn primary" href="https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(origin) + '" target="_blank" rel="noopener">Googleマップで場所を見る</a>' +
        '<a class="btn" href="' + esc(p.url) + '" target="_blank" rel="noopener">掲載ページを見る</a>';

      /* 地図 */
      var g = null;
      var mapReady = loadGoogleMaps()
        .then(function (gm) {
          g = new GMap(gm, home);
          g.circle(home, AREA_RADIUS);
          g.pin(home, 'home', '家', p.name, '<strong>' + esc(p.name) + '</strong><br>' + esc(geo.area) + 'のあたり', 30);
          stations.forEach(function (s) {
            g.pin(s.pt, 'station', '駅', s.name + '駅', function () {
              return '<strong>' + esc(s.name) + '駅</strong><br>' + walkShort(s);
            }, 20);
          });
          g.fit();
          return gm;
        })
        .catch(function () {
          els.map.innerHTML = '<p class="map-fallback">地図を読み込めませんでした。下のリストと Googleマップのリンクを使ってください。</p>';
          return null;
        });

      /* スーパー → 徒歩の時間 */
      mapReady
        .then(function (gm) { return findSupermarkets(gm, home); })
        .then(function (found) {
          superSource = found.source;
          var items = found.items;
          items.forEach(function (s) {
            s.d = dist(home, [s.lat, s.lng]);
            s.listed = !s.extra && matchesListed(s.name, listedNames);
          });
          items.sort(function (a, b) { return a.d - b.d; });
          var top = items.slice(0, 4);
          items.forEach(function (s) { if ((s.listed || s.extra) && top.indexOf(s) === -1) top.push(s); });
          supers = top;
          renderSupers();
          if (g && top.length) {
            top.forEach(function (s) {
              g.pin([s.lat, s.lng], 'market' + (s.listed ? ' listed' : ''), '買', s.name, function () {
                return '<strong>' + esc(s.name) + '</strong><br>' + walkShort(s);
              }, s.listed ? 15 : 10);
            });
            g.fit();
          }
        })
        .catch(function () {
          supers = null;
          els.supers.innerHTML = '<li class="muted">スーパーの情報を読み込めませんでした。時間をおいてページを再読み込みしてください。</li>';
        })
        .then(function () {
          var targets = stations.concat(supers || []);
          var pts = targets.map(function (t) { return t.pt || [t.lat, t.lng]; });
          return walkingRoutes(home, pts).then(function (routes) {
            targets.forEach(function (t, i) { if (routes[i]) t.route = routes[i]; });
            renderStations();
            renderSupers();
            els.note.textContent = '徒歩の時間は Google の徒歩ルートで計算しています（物件のあたりから）。';
          });
        })
        .catch(function (err) {
          diag('Google の徒歩ルート（Routes API）', err);
          els.note.textContent = '徒歩の時間は、直線距離を1.3倍して分速80mで割った目安です。';
        });
    })
    .catch(function () {
      showError('データを読み込めませんでした。通信状態を確認して、ページを再読み込みしてください。');
    });
})();
