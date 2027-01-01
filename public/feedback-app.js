(function () {
  'use strict';
  var AVATAR = 'https://workbuddy-space-static.codebuddy.work/image/8lt1NGPGDTfdqYC0XhAK6Y.jpg';
  var CATS = [
    {code:'AVE', glyph:'✦', name:'想法', desc:'功能建议、体验优化与内容提案', pri:'P3'},
    {code:'BVE', glyph:'⚠', name:'严重问题', desc:'核心功能不可用、数据错误', pri:'P1'},
    {code:'CVE', glyph:'◈', name:'非严重问题', desc:'局部异常、样式瑕疵、小故障', pri:'P2'},
    {code:'DVE', glyph:'⛨', name:'重大安全事故', desc:'数据泄露、越权、服务中断', pri:'P0'},
    {code:'EVE', glyph:'⚙', name:'后端安全事故', desc:'接口越权、注入、配置泄露', pri:'P0'},
    {code:'FVE', glyph:'◇', name:'前端安全事故', desc:'XSS、CSRF、前端信息暴露', pri:'P0'},
    {code:'GVE', glyph:'☁', name:'上游问题', desc:'Render / Cloudflare 等第三方', pri:'P0'}
  ];
  var STATUS = ['待审核','已确认','处理中','已修复','已关闭','无法复现','重复反馈','不予处理'];
  var PRIORITIES = ['P0','P1','P2','P3'];
  var reports = [], comments = [];
  var ui = {status:'全部', category:'全部', sort:'new', query:'', detailId:'', detailIndex:-1, view:'home'};
  var reviewFilter = '待审核';
  var draftTimer = null, toastTimer = null;

  var adminAuthed = false;

  function currentRole(){
    try { return localStorage.getItem('nyan_role') === 'admin' ? 'admin' : 'user'; }
    catch (e) { return 'user'; }
  }
  function isAdmin(){ return currentRole() === 'admin' && adminAuthed; }
  function setRole(role){
    try {
      if (role === 'admin') localStorage.setItem('nyan_role', 'admin');
      else localStorage.removeItem('nyan_role');
    } catch (e) {}
  }
  function applyRole(){
    var role = isAdmin() ? 'admin' : 'user';
    document.body.setAttribute('data-role', role);
    Array.prototype.forEach.call(document.querySelectorAll('#roleSwitch button'), function(b){
      b.classList.toggle('on', b.getAttribute('data-role') === role);
    });
    if (role !== 'admin' && ui.view === 'review') { go('home'); }
    else if (ui.view === 'review') renderReview();
    if (ui.view === 'detail') renderDetail();
  }
  function refreshAdminStatus(){
    return api('/api/feedback/admin/status').then(function(r){
      adminAuthed = !!(r && r.admin);
      if (!adminAuthed) setRole('user');
      return adminAuthed;
    }).catch(function(){ adminAuthed = false; return false; });
  }
  function openAdminModal(){
    var m = $('adminModal'); if (!m) return;
    $('adminMsg').textContent = '';
    $('adminPwd').value = '';
    m.classList.remove('hidden');
    setTimeout(function(){ try { $('adminPwd').focus(); } catch (e) {} }, 30);
  }
  function closeAdminModal(){ var m = $('adminModal'); if (m) m.classList.add('hidden'); }
  function doAdminLogin(){
    var pwd = $('adminPwd') ? $('adminPwd').value : '';
    if (!pwd) { $('adminMsg').textContent = '请输入管理员密码'; return; }
    var btn = $('adminLoginBtn');
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = '验证中...';
    api('/api/feedback/admin/login', {method:'POST', body:{password: pwd}}).then(function(){
      adminAuthed = true;
      setRole('admin');
      btn.disabled = false; btn.textContent = '登录';
      closeAdminModal(); applyRole();
      toast('管理员登录成功');
      if (ui.view !== 'review') go('review');
    }).catch(function(err){
      btn.disabled = false; btn.textContent = '登录';
      $('adminMsg').textContent = (err && err.message) ? err.message : '密码错误';
    });
  }
  function doAdminLogout(){
    api('/api/feedback/admin/logout', {method:'POST'}).catch(function(){}).then(function(){
      adminAuthed = false; setRole('user'); applyRole(); toast('已退出管理员登录');
    });
  }
  function verdictOf(st){
    if (st === '已修复') return {cls:'ok', text:'✔ 审核结论：已修复，感谢你的反馈！'};
    if (st === '已关闭') return {cls:'ok', text:'✔ 审核结论：已关闭（已验证修复或不再跟进）'};
    if (st === '无法复现') return {cls:'no', text:'✖ 审核结论：暂无法复现，请补充复现步骤或环境信息'};
    if (st === '重复反馈') return {cls:'no', text:'✖ 审核结论：重复反馈，已合并至原工单'};
    if (st === '不予处理') return {cls:'no', text:'✖ 审核结论：不予处理（不符合反馈范围）'};
    if (st === '处理中') return {cls:'', text:'… 审核结论：处理中，修复后将在此告知'};
    if (st === '已确认') return {cls:'', text:'… 审核结论：已确认，等待修复'};
    return {cls:'', text:'… 等待管理员审核'};
  }
  function defaultVerdict(status){
    if (status === '已修复') return '经审核，该问题已修复，感谢你的反馈。';
    if (status === '已确认') return '你的反馈已确认，我们将尽快安排处理。';
    if (status === '处理中') return '该问题正在处理中，修复后会在这里同步。';
    if (status === '已关闭') return '该工单已关闭。';
    if (status === '无法复现') return '暂时无法复现该问题，请补充复现步骤或环境信息。';
    if (status === '重复反馈') return '该反馈与已有工单重复，已合并处理。';
    if (status === '不予处理') return '经评估，该反馈不在处理范围内。';
    return '经审核，该问题尚未修复，我们会继续跟进。';
  }

  function $(id){ return document.getElementById(id); }
  function h(tag, cls, text){
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = String(text);
    return e;
  }
  function setText(el, text){ if (el) el.textContent = String(text); }
  function toast(msg){
    var t = $('toast'); if (!t) return;
    t.textContent = msg; t.classList.add('show');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function(){ t.classList.remove('show'); }, 2400);
  }
  function catOf(code){
    for (var i=0;i<CATS.length;i++) if (CATS[i].code === code) return CATS[i];
    return CATS[0];
  }
  function fmtDate(v){
    if (!v) return '—';
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v).slice(0,16);
    try {
      return d.toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
    } catch (e) { return String(v).slice(0,16); }
  }
  function num(v){ var n = Number(v); return isFinite(n) ? n : 0; }
  function val(row, key){ return row[key] === undefined || row[key] === null ? '' : row[key]; }
  function safe(v){ return String(v === undefined || v === null ? '' : v); }

  /* ---------- API ---------- */
  function api(path, opts){
    var o = opts || {};
    var init = { method: o.method || 'GET', headers: {} };
    if (o.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(o.body);
    }
    return fetch(path, init).then(function(res){
      return res.json().catch(function(){ return {}; }).then(function(data){
        if (!res.ok) throw new Error((data && data.error) || ('请求失败 (' + res.status + ')'));
        return data;
      });
    });
  }
  function replaceLocal(updated){
    if (!updated) return;
    for (var i=0;i<reports.length;i++) if (reports[i]._id === updated._id) { reports[i] = updated; return; }
  }
  function applyStats(m){
    setText($('statTotal'), typeof m.total === 'number' ? m.total : reports.length);
    setText($('statFixed'), typeof m.fixed === 'number' ? m.fixed : '—');
    setText($('statVotes'), typeof m.votes === 'number' ? m.votes : '—');
  }
  function loadData(){
    api('/api/feedback/bootstrap').then(function(data){
      reports = data.reports || [];
      comments = data.comments || [];
      applyStats(data.stats || {});
      renderStates();
    }).catch(function(err){
      console.error('[api] 加载失败:', err);
      reports = []; comments = []; renderStates();
      toast('数据加载失败，请检查网络后刷新');
    });
  }
  function loadStats(){
    api('/api/feedback/stats').then(applyStats).catch(function(err){ console.error('[api] 统计失败:', err); });
  }
  function patchReport(r, payload, okMsg){
    return api('/api/feedback/reports/' + encodeURIComponent(r._id), {method:'PATCH', body: payload})
      .then(function(data){
        replaceLocal(data.report);
        renderDetail(); renderList(); renderHome(); loadStats();
        if (okMsg) toast(okMsg);
        return data;
      })
      .catch(function(err){
        console.error('[api] 更新失败:', err);
        toast('更新失败：' + err.message);
        throw err;
      });
  }

  /* ---------- options ---------- */
  function renderOptions(){
    var sf = $('catFilter'); if (!sf) return;
    sf.innerHTML = '';
    var allc = h('option', '', '全部分类'); allc.value = '全部'; sf.appendChild(allc);
    CATS.forEach(function(c){
      var o = h('option','', c.code + ' ' + c.name); o.value = c.code; sf.appendChild(o);
    });
    sf.value = ui.category;
    var ps = $('prioSelect'); ps.innerHTML = '';
    PRIORITIES.forEach(function(p){
      var o = h('option','', p + ({P0:' 紧急',P1:' 高',P2:' 中',P3:' 低'}[p]));
      o.value = p; ps.appendChild(o);
    });
    var se = $('statusEdit'); se.innerHTML = '';
    STATUS.forEach(function(s){ var o = h('option','', s); o.value = s; se.appendChild(o); });
    renderChips(); renderCatPick(); restoreDraft(); updateIdPreview();
  }

  /* ---------- rendering ---------- */
  function renderStates(){
    renderCats(); renderChips(); renderHome(); renderList();
    if (ui.view === 'detail') renderDetail();
    if (ui.view === 'review') renderReview();
  }
  function countByCode(code){
    var n = 0;
    reports.forEach(function(r){ if (safe(val(r,'编号')).indexOf(code) === 0) n++; });
    return n;
  }
  function renderCats(){
    var grid = $('catGrid'); grid.innerHTML = '';
    CATS.forEach(function(c){
      var card = h('button','cat cat-' + c.code);
      var top = h('div','top');
      top.appendChild(h('span','glyph', c.glyph));
      var box = h('div');
      box.appendChild(h('div','code', c.code + 'VE'));
      box.appendChild(h('h3','', c.name));
      top.appendChild(box);
      card.appendChild(top);
      card.appendChild(h('p','', c.desc));
      card.appendChild(h('span','count', countByCode(c.code) + ' 条'));
      card.addEventListener('click', function(){ ui.category = c.code; ui.status = '全部'; renderChips(); go('reports'); });
      grid.appendChild(card);
    });
  }
  function renderChips(){
    var box = $('statusChips'); box.innerHTML = '';
    ['全部'].concat(STATUS).forEach(function(s){
      var b = h('button','chip-btn' + (ui.status === s ? ' on' : ''), s);
      b.addEventListener('click', function(){ ui.status = s; renderChips(); renderList(); });
      box.appendChild(b);
    });
  }
  function filtered(){
    var q = ui.query.toLowerCase();
    var out = reports.filter(function(r){
      var okS = ui.status === '全部' || safe(val(r,'状态')) === ui.status;
      var okC = ui.category === '全部' || safe(val(r,'编号')).indexOf(ui.category) === 0;
      var hay = (safe(val(r,'标题')) + ' ' + safe(val(r,'编号')) + ' ' + safe(val(r,'报告人')) + ' ' + safe(val(r,'详细描述'))).toLowerCase();
      return okS && okC && (!q || hay.indexOf(q) >= 0);
    });
    out.sort(function(a,b){
      if (ui.sort === 'votes') return num(val(b,'票数')) - num(val(a,'票数'));
      var da = new Date(val(a,'提交时间')).getTime() || 0;
      var db2 = new Date(val(b,'提交时间')).getTime() || 0;
      return ui.sort === 'old' ? da - db2 : db2 - da;
    });
    return out;
  }
  function reportRow(r){
    var code = safe(val(r,'编号')).slice(0,3);
    var c = catOf(code);
    var st = safe(val(r,'状态')) || '待审核';
    var row = h('button','row');
    row.appendChild(h('span','rid', val(r,'编号')));
    var main = h('span','rmain');
    main.appendChild(h('span','title', val(r,'标题')));
    var meta = h('span','rmeta');
    meta.appendChild(h('span','chip', 'st-' + st, c.code + ' ' + c.name));
    meta.appendChild(h('span','', fmtDate(val(r,'提交时间'))));
    meta.appendChild(h('span','', '👁 ' + num(val(r,'浏览量'))));
    main.appendChild(meta);
    row.appendChild(main);
    var side = h('span','rside');
    var vt = h('span','vote'); vt.appendChild(h('span','arrow','▲')); vt.appendChild(h('span','', num(val(r,'票数'))));
    side.appendChild(vt);
    side.appendChild(h('span','pri pri-' + safe(val(r,'优先级')), val(r,'优先级')));
    row.appendChild(side);
    row.addEventListener('click', function(){ openDetail(r._id); });
    return row;
  }
  function renderHome(){
    var box = $('homeList'); box.innerHTML = '';
    if (!reports.length) { box.appendChild(empty('还没有工单，来提交第一条吧')); return; }
    var sorted = reports.slice().sort(function(a,b){
      return (new Date(val(b,'提交时间')).getTime() || 0) - (new Date(val(a,'提交时间')).getTime() || 0);
    });
    for (var i=0;i<sorted.length && i<5;i++) box.appendChild(reportRow(sorted[i]));
  }
  function renderList(){
    var box = $('reportList'); box.innerHTML = '';
    var arr = filtered();
    setText($('listCount'), '共 ' + arr.length + ' 条工单');
    if (!arr.length) { box.appendChild(empty(ui.query ? '没有匹配的工单' : '暂无符合条件的工单')); return; }
    var frag = document.createDocumentFragment();
    arr.forEach(function(r){ frag.appendChild(reportRow(r)); });
    box.appendChild(frag);
  }
  function empty(msg){
    var d = h('div','state'); d.appendChild(h('div','big','✧')); d.appendChild(h('b','', msg));
    d.appendChild(h('span','', '换个筛选条件试试，或提交一条新反馈')); return d;
  }

  /* ---------- detail ---------- */
  function openDetail(id){
    ui.detailId = id;
    location.hash = '#/detail/' + encodeURIComponent(id);
  }
  function currentReport(){
    for (var i=0;i<reports.length;i++) if (reports[i]._id === ui.detailId) return reports[i];
    return null;
  }
  function addPara(container, tag, text){ container.appendChild(h(tag, '', text)); }
  function renderDetail(){
    var r = currentReport();
    if (!r) {
      $('dTitle').textContent = '工单不存在或已被删除';
      $('dBody').innerHTML = '';
      $('cmtList').innerHTML = '';
      return;
    }
    var c = catOf(safe(val(r,'编号')).slice(0,3));
    var st = safe(val(r,'状态')) || '待审核';
    $('crumbId').textContent = val(r,'编号');
    var ds = $('dStatus'); ds.textContent = c.code + ' ' + c.name + ' · ' + st; ds.className = 'chip st-' + st;
    var dp = $('dPri'); dp.textContent = val(r,'优先级'); dp.className = 'pri pri-' + safe(val(r,'优先级'));
    $('dId').textContent = val(r,'编号');
    $('dTitle').textContent = val(r,'标题');
    $('dReporter').firstChild.nodeValue = safe(val(r,'报告人')) + ' ';
    $('dMeta').textContent = c.name + '星球 · ' + fmtDate(val(r,'提交时间')) + ' · ' + num(val(r,'浏览量')) + ' 次阅读 · 约 1 分钟';
    var dv = $('dVerdict');
    if (dv) {
      var vd = verdictOf(st);
      dv.className = 'verdict' + (vd.cls ? ' ' + vd.cls : '');
      dv.textContent = vd.text;
    }
    var body = $('dBody'); body.innerHTML = '';
    var isPublic = val(r,'是否公开') !== false;
    if (!isPublic) {
      body.appendChild(h('div','sec-badge','⛨ 私密披露中 · 细节已脱敏'));
      addPara(body,'p','该工单属于安全类反馈，修复前不公开利用细节。维护者已收到通知。');
    }
    body.appendChild(h('h2','','问题说明'));
    addPara(body,'p', val(r,'详细描述') || '（未填写描述）');
    if (val(r,'复现步骤')) { body.appendChild(h('h2','','复现步骤')); addPara(body,'p', val(r,'复现步骤')); }
    if (val(r,'期望结果')) { body.appendChild(h('h2','','期望 / 实际结果')); addPara(body,'p', val(r,'期望结果')); }
    if (val(r,'环境信息')) { body.appendChild(h('h2','','环境信息')); addPara(body,'p', val(r,'环境信息')); }
    body.appendChild(h('h2','','处理建议'));
    addPara(body,'p','默认优先级 ' + safe(val(r,'优先级')) + '，响应时限参见《反馈机制》。如确认可复现，工单将进入「处理中」，修复验证后关闭。');
    var note = h('div','note', '编号规则：' + val(r,'编号') + ' — 类别 ' + c.code + '，日期取自提交日，同日同类追加序号。');
    body.appendChild(note);

    var re = $('reactions'); re.innerHTML = '';
    ['❤️','👍','😮','😂','🔥','🎉','🙌','😿'].forEach(function(emo){
      var b = h('button','',emo);
      if (localStorage.getItem('nyan_react_' + ui.detailId + '_' + emo)) b.classList.add('on');
      b.addEventListener('click', function(){
        var k = 'nyan_react_' + ui.detailId + '_' + emo;
        if (localStorage.getItem(k)) { localStorage.removeItem(k); b.classList.remove('on'); }
        else { localStorage.setItem(k,'1'); b.classList.add('on'); }
      });
      re.appendChild(b);
    });
    $('voteNum').textContent = num(val(r,'票数'));
    $('favNum').textContent = num(val(r,'收藏数'));
    $('btnVote').disabled = !!localStorage.getItem('nyan_voted_' + ui.detailId);
    $('btnVote').textContent = $('btnVote').disabled ? '▲ 已投票 ' + num(val(r,'票数')) : '▲ 点赞 ' + num(val(r,'票数'));
    $('btnFav').textContent = localStorage.getItem('nyan_fav_' + ui.detailId) ? '★' : '☆';
    $('btnFav2').textContent = (localStorage.getItem('nyan_fav_' + ui.detailId) ? '★' : '☆') + ' 收藏 ' + num(val(r,'收藏数'));
    $('statusEdit').value = st;
    $('btnFeature').textContent = val(r,'精华') ? '✦ 已设精华' : '✦ 设为精华';
    $('btnPin').textContent = val(r,'置顶') ? '⇧ 已置顶' : '⇧ 置顶';
    renderComments(); renderPager(); bumpView(r);
  }
  function renderPager(){
    var arr = filtered();
    var realIdx = -1;
    for (var i=0;i<arr.length;i++) if (arr[i]._id === ui.detailId) realIdx = i;
    var prev = $('prevReport'), next = $('nextReport');
    prev.disabled = true; next.disabled = true;
    prev.textContent = '← 没有了'; next.textContent = '没有了 →';
    if (realIdx > 0) {
      var p = arr[realIdx-1]; prev.disabled = false;
      prev.textContent = '← ' + safe(val(p,'标题')).slice(0,16);
      prev.onclick = function(){ openDetail(p._id); };
    }
    if (realIdx >= 0 && realIdx < arr.length-1) {
      var n = arr[realIdx+1]; next.disabled = false;
      next.textContent = safe(val(n,'标题')).slice(0,16) + ' →';
      next.onclick = function(){ openDetail(n._id); };
    }
  }
  function renderComments(){
    var box = $('cmtList'); box.innerHTML = '';
    var code = safe(val(currentReport() || {},'编号'));
    var list = comments.filter(function(c){ return safe(val(c,'工单编号')) === code; });
    setText($('cmtCount'), list.length);
    if (!list.length) {
      var e = h('div','state'); e.appendChild(h('div','big','💬'));
      e.appendChild(h('b','','还没有评论，来抢沙发吧')); box.appendChild(e); return;
    }
    list.forEach(function(c){
      var d = h('div','cmt');
      var im = h('img'); im.src = AVATAR; im.width = 34; im.height = 34; im.setAttribute('loading','lazy'); im.alt = '头像';
      d.appendChild(im);
      var b = h('div','cb');
      var n = h('div','cn', safe(val(c,'作者')));
      if (val(c,'是否官方')) n.appendChild(h('span','official','官方'));
      n.appendChild(h('span','', fmtDate(val(c,'提交时间'))));
      b.appendChild(n); b.appendChild(h('div','ct', val(c,'内容')));
      d.appendChild(b); box.appendChild(d);
    });
  }
  function bumpView(r){
    var k = 'nyan_viewed_' + r._id;
    if (localStorage.getItem(k)) return;
    localStorage.setItem(k,'1');
    api('/api/feedback/reports/' + encodeURIComponent(r._id), {method:'PATCH', body:{inc:{'浏览量':1}}})
      .then(function(data){
        if (data.report) { r['浏览量'] = data.report['浏览量']; $('dMeta').textContent = catOf(safe(val(r,'编号')).slice(0,3)).name + '星球 · ' + fmtDate(val(r,'提交时间')) + ' · ' + num(val(r,'浏览量')) + ' 次阅读 · 约 1 分钟'; }
      })
      .catch(function(err){ console.error('[api] 浏览量更新失败:', err); localStorage.removeItem(k); });
  }

  /* ---------- moderation panel ---------- */
  function renderReview(){
    if (!isAdmin()) return;
    var chips = $('reviewChips'); if (!chips) return;
    chips.innerHTML = '';
    ['待审核','已确认','处理中','已修复','已关闭','全部'].forEach(function(s){
      var b = h('button','chip-btn' + (reviewFilter === s ? ' on' : ''), s);
      b.addEventListener('click', function(){ reviewFilter = s; renderReview(); });
      chips.appendChild(b);
    });
    var box = $('reviewList'); box.innerHTML = '';
    var list = reports.filter(function(r){ return reviewFilter === '全部' || safe(val(r,'状态')) === reviewFilter; });
    list.sort(function(a,b){
      var pa = safe(val(a,'状态')) === '待审核' ? 0 : 1;
      var pb = safe(val(b,'状态')) === '待审核' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (new Date(val(b,'提交时间')).getTime() || 0) - (new Date(val(a,'提交时间')).getTime() || 0);
    });
    if (!list.length) {
      var e = h('div','state'); e.appendChild(h('div','big','⚖'));
      e.appendChild(h('b','', '该状态下暂无工单')); box.appendChild(e); return;
    }
    list.forEach(function(r){ box.appendChild(reviewCard(r)); });
  }
  function reviewCard(r){
    var st = safe(val(r,'状态')) || '待审核';
    var card = h('div','rev');
    var head = h('div','rev-head');
    head.appendChild(h('span','rid', val(r,'编号')));
    head.appendChild(h('span','chip st-' + st, st));
    head.appendChild(h('span','pri pri-' + safe(val(r,'优先级')), val(r,'优先级')));
    head.appendChild(h('span','tiny', '报告人：' + safe(val(r,'报告人')) + ' · ' + fmtDate(val(r,'提交时间'))));
    card.appendChild(head);
    card.appendChild(h('h4','', val(r,'标题')));
    card.appendChild(h('div','desc', safe(val(r,'详细描述')).slice(0, 260) + (safe(val(r,'详细描述')).length > 260 ? '…' : '')));
    var actions = h('div','rev-actions');
    var sel = h('select');
    STATUS.forEach(function(s){ var o = h('option','', s); o.value = s; sel.appendChild(o); });
    sel.value = st;
    var ta = h('textarea'); ta.maxLength = 300; ta.placeholder = '审核结论通知（将作为官方评论发送给用户）';
    ta.value = defaultVerdict(st);
    sel.addEventListener('change', function(){ ta.value = defaultVerdict(sel.value); });
    var btn = h('button','btn btn-primary btn-sm', '审核并通知');
    btn.type = 'button';
    btn.addEventListener('click', function(){
      if (btn.disabled) return;
      btn.disabled = true; btn.textContent = '审核中...';
      var newStatus = sel.value;
      var verdict = ta.value.trim() || defaultVerdict(newStatus);
      api('/api/feedback/reports/' + encodeURIComponent(r._id), {method:'PATCH', body:{set:{'状态': newStatus}}})
        .then(function(){
          return api('/api/feedback/reports/' + encodeURIComponent(r._id) + '/comments', {
            method:'POST',
            body:{'作者':'Nyanlight 管理员', '内容': verdict}
          });
        })
        .then(function(){
          toast('已审核并通知：' + newStatus);
          loadData();
        })
        .catch(function(err){
          console.error('[api] 审核失败:', err);
          btn.disabled = false; btn.textContent = '审核并通知';
          toast('审核失败：' + err.message);
        });
    });
    actions.appendChild(sel); actions.appendChild(ta); actions.appendChild(btn);
    card.appendChild(actions);
    return card;
  }

  /* ---------- submit form ---------- */
  function renderCatPick(){
    var box = $('catPick'); box.innerHTML = '';
    CATS.forEach(function(c){
      var b = h('button','catopt'); b.setAttribute('data-code', c.code);
      b.appendChild(h('span','g', c.glyph));
      var t = h('span'); t.appendChild(h('b','', c.code + ' · ' + c.name)); t.appendChild(h('small','', c.desc));
      b.appendChild(t);
      b.addEventListener('click', function(){
        var form = $('submitForm');
        form.setAttribute('data-cat', c.code);
        Array.prototype.forEach.call(box.children, function(x){ x.classList.remove('on'); });
        b.classList.add('on');
        $('prioSelect').value = c.pri;
        $('isPublic').checked = !(c.code === 'DVE' || c.code === 'EVE' || c.code === 'FVE' || c.code === 'GVE');
        updateIdPreview(); saveDraft();
      });
      box.appendChild(b);
    });
  }
  function selectedCat(){ return $('submitForm').getAttribute('data-cat') || 'AVE'; }
  function nextSeq(code){
    var d = new Date();
    var prefix = code + String(d.getFullYear()).slice(2) + '-' + (d.getMonth()+1) + '-' + d.getDate();
    var n = 1;
    reports.forEach(function(r){
      var s = safe(val(r,'编号'));
      if (s.indexOf(prefix) === 0) {
        var rest = s.slice(prefix.length);
        if (rest && /^-\d+$/.test(rest)) { var k = parseInt(rest.slice(1),10); if (k >= n) n = k + 1; }
        else { n = Math.max(n, 2); }
      }
    });
    return prefix + (n > 1 ? '-' + n : '');
  }
  function updateIdPreview(){ setText($('idPreview'), nextSeq(selectedCat())); }
  function draftFields(){ return ['title','reporter','desc','steps','expect','env','contact']; }
  function saveDraft(){
    if (!draftTimer) draftTimer = setTimeout(function(){
      try {
        var d = {}, form = $('submitForm');
        draftFields().forEach(function(n){
          var el = form.querySelector('[name="'+n+'"]');
          if (el) d[n] = el.value;
        });
        d.cat = selectedCat(); d.public = $('isPublic').checked;
        localStorage.setItem('nyanlight_feedback_draft', JSON.stringify(d));
      } catch (err) { /* storage unavailable: degrade silently */ }
      draftTimer = null;
    }, 300);
  }
  function restoreDraft(){
    try {
      var raw = localStorage.getItem('nyanlight_feedback_draft');
      if (!raw) return;
      var d = JSON.parse(raw), form = $('submitForm');
      draftFields().forEach(function(n){
        var el = form.querySelector('[name="'+n+'"]');
        if (el && d[n] !== undefined) el.value = d[n];
      });
      if (d.cat) {
        form.setAttribute('data-cat', d.cat);
        Array.prototype.forEach.call($('catPick').children, function(x){
          if (x.getAttribute('data-code') === d.cat) x.classList.add('on');
        });
      }
      if (typeof d.public === 'boolean') $('isPublic').checked = d.public;
      updateIdPreview();
    } catch (err) { /* ignore malformed draft */ }
  }
  function clearDraft(){ try { localStorage.removeItem('nyanlight_feedback_draft'); } catch (e) {} }
  function initForm(){
    var form = $('submitForm');
    form.setAttribute('data-cat','AVE');
    Array.prototype.forEach.call(form.querySelectorAll('input,textarea,select'), function(el){
      el.addEventListener('input', saveDraft);
      el.addEventListener('change', saveDraft);
    });
    if ($('catPick').children[0]) $('catPick').children[0].classList.add('on');
    form.addEventListener('submit', function(e){
      e.preventDefault();
      var btn = $('submitBtn');
      if (btn.disabled) return;
      var code = selectedCat();
      var title = form.querySelector('[name="title"]').value.trim();
      var reporter = form.querySelector('[name="reporter"]').value.trim();
      var desc = form.querySelector('[name="desc"]').value.trim();
      if (!title || !reporter || !desc) { toast('请填写标题、报告人和详细描述'); return; }
      btn.disabled = true; btn.textContent = '提交中...';
      var payload = {
        '标题': title,
        '分类': catOf(code).code + ' ' + catOf(code).name,
        '优先级': form.querySelector('[name="priority"]').value,
        '报告人': reporter,
        '详细描述': desc,
        '复现步骤': form.querySelector('[name="steps"]').value,
        '期望结果': form.querySelector('[name="expect"]').value,
        '环境信息': form.querySelector('[name="env"]').value,
        '联系方式': form.querySelector('[name="contact"]').value,
        '是否公开': $('isPublic').checked
      };
      api('/api/feedback/reports', {method:'POST', body: payload})
        .then(function(data){
          var created = data.report || {};
          clearDraft(); form.reset();
          btn.disabled = false; btn.textContent = '提交反馈 →';
          form.setAttribute('data-cat','AVE');
          Array.prototype.forEach.call($('catPick').children, function(x){ x.classList.remove('on'); });
          if ($('catPick').children[0]) $('catPick').children[0].classList.add('on');
          loadData(); go('reports');
          toast('提交成功！编号 ' + (created['编号'] || nextSeq(code)));
        })
        .catch(function(err){
          console.error('[api] 提交失败:', err);
          btn.disabled = false; btn.textContent = '提交反馈 →';
          toast('提交失败：' + err.message);
        });
    });
  }

  /* ---------- interactions ---------- */
  function toggleFav(){
    var r = currentReport(); if (!r) return;
    var k = 'nyan_fav_' + r._id, on = !!localStorage.getItem(k);
    if (on) localStorage.removeItem(k); else localStorage.setItem(k,'1');
    patchReport(r, {inc:{'收藏数': on ? -1 : 1}}, on ? '已取消收藏' : '已收藏')
      .catch(function(){ if (on) localStorage.setItem(k,'1'); else localStorage.removeItem(k); renderDetail(); });
  }
  function initInteractions(){
    Array.prototype.forEach.call(document.querySelectorAll('#roleSwitch button'), function(b){
      b.addEventListener('click', function(){
        if (b.getAttribute('data-role') === 'admin') {
          if (isAdmin()) { applyRole(); go('review'); return; }
          if (adminAuthed) { setRole('admin'); applyRole(); go('review'); return; }
          setRole('user'); applyRole(); openAdminModal(); return;
        }
        setRole('user'); applyRole(); toast('已切换为 USER 视图');
      });
    });
    if ($('adminLoginBtn')) $('adminLoginBtn').addEventListener('click', doAdminLogin);
    if ($('adminCancel')) $('adminCancel').addEventListener('click', closeAdminModal);
    if ($('adminPwd')) $('adminPwd').addEventListener('keydown', function(e){
      if (e.key === 'Enter' || e.keyCode === 13) doAdminLogin();
    });
    if ($('adminModal')) $('adminModal').addEventListener('click', function(e){
      if (e.target === $('adminModal')) closeAdminModal();
    });
    if ($('btnAdminLogout')) $('btnAdminLogout').addEventListener('click', doAdminLogout);
    document.addEventListener('click', function(e){
      var t = e.target.closest ? e.target.closest('[data-go]') : null;
      if (t) { e.preventDefault(); go(t.getAttribute('data-go')); }
    });
    $('searchInput').addEventListener('input', function(e){
      ui.query = e.target.value.trim();
      renderList();
      if (ui.view !== 'reports' && ui.query) go('reports');
    });
    $('catFilter').addEventListener('change', function(e){ ui.category = e.target.value; renderList(); });
    $('sortSelect').addEventListener('change', function(e){ ui.sort = e.target.value; renderList(); });
    $('btnVote').addEventListener('click', function(){
      var r = currentReport(); if (!r) return;
      var k = 'nyan_voted_' + r._id;
      if (localStorage.getItem(k)) { toast('你已经投过票啦'); return; }
      localStorage.setItem(k,'1');
      patchReport(r, {inc:{'票数':1}}, '投票成功')
        .catch(function(){ localStorage.removeItem(k); renderDetail(); });
    });
    $('btnFav').addEventListener('click', toggleFav);
    $('btnFav2').addEventListener('click', toggleFav);
    $('btnFeature').addEventListener('click', function(){
      var r = currentReport(); if (!r) return;
      patchReport(r, {set:{'精华': !val(r,'精华')}}, val(r,'精华') ? '已取消精华' : '已设为精华');
    });
    $('btnPin').addEventListener('click', function(){
      var r = currentReport(); if (!r) return;
      patchReport(r, {set:{'置顶': !val(r,'置顶')}}, val(r,'置顶') ? '已取消置顶' : '已置顶到主页');
    });
    $('btnShare').addEventListener('click', function(){
      var url = location.href;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function(){ toast('链接已复制'); }).catch(function(){ toast(url); });
      } else { toast(url); }
    });
    $('statusEdit').addEventListener('change', function(e){
      var r = currentReport(); if (!r) return;
      patchReport(r, {set:{'状态': e.target.value}}, '状态已更新为 ' + e.target.value);
    });
    $('cmtSubmit').addEventListener('click', function(){
      var r = currentReport(); if (!r) return;
      var text = $('cmtText').value.trim();
      if (!text) { toast('写点什么再发表吧'); return; }
      if (text.length > 500) { toast('评论最多 500 字'); return; }
      var btn = $('cmtSubmit'); btn.disabled = true; btn.textContent = '发表中...';
      api('/api/feedback/reports/' + encodeURIComponent(r._id) + '/comments', {
        method:'POST',
        body:{'作者': safe(localStorage.getItem('nyan_nick')) || '匿名星友', '内容': text}
      }).then(function(){
        $('cmtText').value = ''; btn.disabled = false; btn.textContent = '发表评论';
        toast('评论已发表'); loadData();
      }).catch(function(err){
        console.error('[api] 评论失败:', err);
        btn.disabled = false; btn.textContent = '发表评论'; toast('发表失败：' + err.message);
      });
    });
  }

  /* ---------- routing ---------- */
  function go(name){
    if (name === 'detail') { location.hash = '#/reports'; return; }
    location.hash = '#/' + name;
  }
  function route(){
    var hash = location.hash || '#/home';
    if (hash.charAt(0) === '#') hash = hash.slice(1);
    if (hash.charAt(0) === '/') hash = hash.slice(1);
    var parts = hash.split('/');
    var name = parts[0] || 'home';
    if (name === 'detail' && parts[1]) {
      ui.detailId = decodeURIComponent(parts[1]);
      name = 'detail';
    }
    if (['home','reports','submit','guide','detail','review'].indexOf(name) < 0) name = 'home';
    if (name === 'review' && !isAdmin()) {
      name = 'home';
      if (location.hash !== '#/home') { location.hash = '#/home'; return; }
    }
    ui.view = name;
    ['home','reports','submit','guide','detail','review'].forEach(function(v){
      $('view-' + v).classList.toggle('hidden', v !== name);
    });
    Array.prototype.forEach.call(document.querySelectorAll('[data-go]'), function(b){
      if (b.closest('.bottom-nav') || b.closest('.nav')) {
        b.classList.toggle('active', b.getAttribute('data-go') === name);
      }
    });
    window.scrollTo(0,0);
    if (name === 'detail') renderDetail();
    if (name === 'reports') renderList();
    if (name === 'review') renderReview();
  }

  window.addEventListener('hashchange', route);
  initForm(); initInteractions(); renderOptions(); loadData(); applyRole();
  refreshAdminStatus().then(function(){ applyRole(); route(); });
})();
