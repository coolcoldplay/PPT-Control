(() => {
  'use strict';
  if (window.AppWebRtcQrPairing) return;

const COPY = { en: offlineMessages };

  const defaults = {
    language: 'en',
    iceGatherTimeoutMs: 15000,
    answerAutoRetryLimit: 3,
    answerAutoRetryDelayMs: 900,
    offerQrCycleMs: 1800,
    answerQrCycleMs: 2200,
    qrChunkSize: 175,
    payloadPrefix: 'bkrtc1',
    qrPrefix: 'bkrtcq1',
    qrDependencyId: 'qrcode-generator',
    qrAssetKey: 'qrcode',
    decoderDependencyId: 'jsqr',
    decoderAssetKey: 'decoder',
    dataChannelLabel: 'app-data',
    dataChannelInit: { ordered: true },
    createDefaultChannel: true,
    autoStartJoinScanner: true,
    notify: null,
    onPeerCreated: null,
    onChannel: null,
    onConnected: null,
    onDisconnected: null,
    onMessage: null,
    onStateChange: null
  };

  const escapeHtml = value => String(value).replace(/[&<>"']/g, ch => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
  const format = (text, vars={}) => String(text).replace(/\{(\w+)\}/g, (_, key) => vars[key] ?? '');
  const randomSession = () => {
    try { const a=new Uint32Array(2); crypto.getRandomValues(a); return Array.from(a,v=>v.toString(36)).join('').slice(0,10); }
    catch { return Math.random().toString(36).slice(2,10); }
  };

  function mount(root, userOptions={}) {
    if (!(root instanceof Element)) throw new TypeError('AppWebRtcQrPairing.mount(root): root must be an Element');
    const options = { ...defaults, ...userOptions, dataChannelInit:{...defaults.dataChannelInit,...(userOptions.dataChannelInit||{})} };
    let language = 'en';
    const t = key => COPY[language]?.[key] ?? COPY.en[key] ?? key;
    const notify = (message, tone='default') => {
      if (typeof options.notify === 'function') options.notify(message, tone);
      else if (tone === 'warning') console.warn(message);
      else console.info(message);
    };

    root.classList.add('app-webrtc-pairing');
    root.innerHTML = shellHtml();
    const q = sel => root.querySelector(sel);
    const qa = sel => Array.from(root.querySelectorAll(sel));

    const state = {
      role:'',
      host:{ pc:null, channel:null, attempt:0, everConnected:false, offerCode:'', answerApplied:false, failureHandling:false, diagnosticTimer:0, diagnosticBusy:false, lastPairStats:null },
      join:{ pc:null, channel:null, pendingOffer:null, attempt:0, everConnected:false, answerCode:'', answerState:'idle', autoRetryCount:0, autoRetryTimer:0, failureHandling:false, diagnosticTimer:0, diagnosticBusy:false, lastPairStats:null },
      qr:{ hostPages:[], hostIndex:0, hostTimer:0, joinPages:[], joinIndex:0, joinTimer:0 },
      scanner:{ mode:'', stream:null, frame:0, decoder:null, canvasCtx:null, lastDecode:0, session:'', total:0, parts:new Map(), generation:0, cameraRequestId:0 },
      connected:false,
      destroyed:false
    };

    function shellHtml() {
      return `
        <div data-webrtc-view="chooser">
          <div class="app-webrtc-panel">
            <div class="app-webrtc-panel-head"><div><h3 data-copy="chooseTitle"></h3><p data-copy="chooseBody"></p></div></div>
            <p class="app-webrtc-lead" data-copy="sameLanShort"></p>
            <div class="app-webrtc-role-grid">
              <button class="app-webrtc-role-card" type="button" data-action="host"><span class="app-webrtc-role-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="12" rx="2"/><path d="M2 20h20l-2-4H4z"/></svg></span><span class="app-webrtc-role-copy"><strong data-copy="hostTitle"></strong><span data-copy="hostBody"></span></span></button>
              <button class="app-webrtc-role-card" type="button" data-action="join"><span class="app-webrtc-role-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/></svg></span><span class="app-webrtc-role-copy"><strong data-copy="joinTitle"></strong><span data-copy="joinBody"></span></span></button>
            </div>
            <details class="app-webrtc-tech-details"><summary data-copy="networkDetails"></summary><p data-copy="sameLan"></p><p data-copy="androidPermission"></p></details>
          </div>
        </div>
        <div data-webrtc-view="host" hidden>${hostHtml()}</div>
        <div data-webrtc-view="join" hidden>${joinHtml()}</div>
        <div class="app-webrtc-fullscreen" data-fullscreen hidden><div class="app-webrtc-fullscreen-card"><div class="app-webrtc-qr" data-fullscreen-qr></div><div class="app-webrtc-qr-meta"><strong data-fullscreen-progress>1 / 1</strong><span data-copy="qrAuto"></span></div><button class="app-webrtc-button" type="button" data-action="close-fullscreen" data-copy="close"></button></div></div>
      `;
    }
    function stepsHtml() {
      return `<div class="app-webrtc-steps"><div class="app-webrtc-step is-active" data-step="1"><strong>1</strong><span data-copy="stepOffer"></span></div><div class="app-webrtc-step" data-step="2"><strong>2</strong><span data-copy="stepAnswer"></span></div><div class="app-webrtc-step" data-step="3"><strong>3</strong><span data-copy="stepConnect"></span></div></div>`;
    }
    function statusHtml(side) {
      return `<div class="app-webrtc-status" role="status" aria-live="polite"><span class="app-webrtc-status-dot" data-status-dot="${side}"></span><span data-status-text="${side}">—</span></div><details class="app-webrtc-tech-details" data-diag-details="${side}"><summary data-copy="diagDetails"></summary><div class="app-webrtc-diagnostic" data-diagnostic="${side}" hidden></div></details>`;
    }
    function qrHtml(side) {
      return `<div class="app-webrtc-qr-wrap"><div class="app-webrtc-qr" data-qr="${side}"><div class="app-webrtc-qr-placeholder" data-copy="offerPlaceholder"></div></div><div class="app-webrtc-qr-meta"><strong data-qr-progress="${side}">—</strong><span data-copy="qrAuto"></span></div><div class="app-webrtc-button-row"><button class="app-webrtc-button small" type="button" data-action="${side}-prev" data-copy="prev"></button><button class="app-webrtc-button small" type="button" data-action="${side}-next" data-copy="next"></button><button class="app-webrtc-button small" type="button" data-action="${side}-fullscreen" data-copy="fullscreen"></button></div></div>`;
    }
    function scannerHtml(side) {
      return `<div class="app-webrtc-scanner-panel" data-scanner-panel="${side}" hidden><div class="app-webrtc-scan"><video playsinline muted data-scan-video="${side}"></video><div class="app-webrtc-scan-guide"></div><canvas data-scan-canvas="${side}" hidden></canvas></div><div class="app-webrtc-scan-meta"><span data-scan-resolution="${side}">—</span><span class="app-webrtc-scan-progress" data-scan-progress="${side}" data-copy="scanStart"></span></div><div class="app-webrtc-scan-chunks" data-scan-chunks="${side}"></div><div class="app-webrtc-field" data-camera-field="${side}" hidden style="margin-top:8px"><label data-copy="camera"></label><select data-camera-select="${side}"></select></div><div class="app-webrtc-button-row" style="margin-top:8px"><button class="app-webrtc-button" type="button" data-action="${side}-stop-camera" data-copy="stopCamera"></button></div></div>`;
    }
    function hostHtml() {
      return `${stepsHtml()}<section class="app-webrtc-panel"><div class="app-webrtc-panel-head"><div><h3 data-copy="hostConnectTitle"></h3><p data-copy="hostConnectBody"></p></div><button class="app-webrtc-button small app-webrtc-role-switch" type="button" data-action="chooser" data-copy="changeRole"></button></div><p class="app-webrtc-lead" data-copy="sameLanShort"></p><div class="app-webrtc-coach" data-coach="host"><strong data-coach-title="host"></strong><span data-coach-body="host"></span></div><div class="app-webrtc-checks" data-webrtc-troubleshoot="host" hidden><strong data-copy="failureChecks"></strong><p data-copy="failureNetwork"></p><p data-copy="androidPermission"></p></div>${statusHtml('host')}<div class="app-webrtc-grid"><div>${qrHtml('host')}<div class="app-webrtc-button-row" style="margin-top:9px"><button class="app-webrtc-button primary" type="button" data-action="host-create" data-copy="createOffer"></button><button class="app-webrtc-button" type="button" data-action="host-copy" data-copy="copyOffer" disabled></button></div><details class="app-webrtc-details"><summary data-copy="manualOffer"></summary><div class="app-webrtc-details-body"><div class="app-webrtc-field"><label data-copy="offerCode"></label><textarea readonly data-host-offer-code></textarea></div></div></details></div><div><div class="app-webrtc-button-row"><button class="app-webrtc-button primary" type="button" data-action="host-scan-answer" data-copy="scanAnswer" disabled></button></div><div class="app-webrtc-helper" data-copy="scanAnswerHint"></div>${scannerHtml('host')}<details class="app-webrtc-details"><summary data-copy="manualAnswer"></summary><div class="app-webrtc-details-body"><div class="app-webrtc-field"><label data-copy="answerCode"></label><textarea data-host-answer-input></textarea></div><button class="app-webrtc-button" type="button" data-action="host-apply-answer" data-copy="applyAnswer" disabled></button></div></details></div></div><div class="app-webrtc-connected" data-connected="host" hidden><strong data-copy="connected"></strong><div class="app-webrtc-helper" data-copy="connectedBody"></div><div class="app-webrtc-button-row" style="margin-top:10px"><button class="app-webrtc-button" type="button" data-action="disconnect" data-copy="disconnect"></button><button class="app-webrtc-button" type="button" data-action="host-create" data-copy="startOver"></button></div></div></section>`;
    }
    function joinHtml() {
      return `${stepsHtml()}<section class="app-webrtc-panel"><div class="app-webrtc-panel-head"><div><h3 data-copy="joinConnectTitle"></h3><p data-copy="joinConnectBody"></p></div><button class="app-webrtc-button small app-webrtc-role-switch" type="button" data-action="chooser" data-copy="changeRole"></button></div><div class="app-webrtc-coach" data-coach="join"><strong data-coach-title="join"></strong><span data-coach-body="join"></span></div><div class="app-webrtc-checks" data-webrtc-troubleshoot="join" hidden><strong data-copy="failureChecks"></strong><p data-copy="failureNetwork"></p><p data-copy="androidPermission"></p></div>${statusHtml('join')}<div data-join-scan><div class="app-webrtc-button-row"><button class="app-webrtc-button primary" type="button" data-action="join-scan-offer" data-copy="scanOffer"></button></div>${scannerHtml('join')}<details class="app-webrtc-details"><summary data-copy="manualOfferReceive"></summary><div class="app-webrtc-details-body"><div class="app-webrtc-field"><label data-copy="offerCode"></label><textarea data-join-offer-input></textarea></div><button class="app-webrtc-button" type="button" data-action="join-use-offer" data-copy="useOffer"></button></div></details></div><div data-join-prepare hidden style="margin-top:12px"><div class="app-webrtc-warning"><strong data-copy="prepareTitle"></strong><div class="app-webrtc-helper" data-copy="prepareBody"></div></div><div class="app-webrtc-button-row" style="margin-top:9px"><button class="app-webrtc-button primary" type="button" data-action="join-create-answer" data-copy="createAnswer"></button></div></div><div data-join-answer hidden style="margin-top:12px">${qrHtml('join')}<details class="app-webrtc-details"><summary data-copy="manualAnswer"></summary><div class="app-webrtc-details-body"><div class="app-webrtc-field"><label data-copy="answerCode"></label><textarea readonly data-join-answer-code></textarea></div><button class="app-webrtc-button" type="button" data-action="join-copy-answer" data-copy="copy"></button></div></details></div><div class="app-webrtc-connected" data-connected="join" hidden><strong data-copy="connected"></strong><div class="app-webrtc-helper" data-copy="connectedBody"></div><div class="app-webrtc-button-row" style="margin-top:10px"><button class="app-webrtc-button" type="button" data-action="disconnect" data-copy="disconnect"></button><button class="app-webrtc-button" type="button" data-action="join-scan-offer" data-copy="startOver"></button></div></div></section>`;
    }

    function applyLanguage() {
      qa('[data-copy]').forEach(el => { const key=el.dataset.copy; el.textContent=t(key); });
      if (!state.role) return;
      setCoach(state.role, coachStageForRole(state.role));
      updateStatusFromConnection(state.role);
      if (state.host.pc) void updateDiagnostics('host', state.host.pc);
      if (state.join.pc) void updateDiagnostics('join', state.join.pc);
    }

    let hostCoachStage='offer', joinCoachStage='scan';
    function coachStageForRole(role){ return role==='host'?hostCoachStage:joinCoachStage; }
    function setCoach(role, stage) {
      if (role==='host') hostCoachStage=stage; else joinCoachStage=stage;
      const map = role==='host' ? {
        offer:['hostCoachOfferTitle','hostCoachOfferBody','normal'], answer:['hostCoachAnswerTitle','hostCoachAnswerBody','normal'], checking:['hostCoachCheckingTitle','hostCoachCheckingBody','normal'], slow:['hostCoachSlowTitle','hostCoachSlowBody','warning'], failed:['hostCoachFailedTitle','hostCoachFailedBody','warning']
      } : {
        scan:['joinCoachScanTitle','joinCoachScanBody','normal'], prepare:['joinCoachPrepareTitle','joinCoachPrepareBody','normal'], answer:['joinCoachAnswerTitle','joinCoachAnswerBody','normal'], failed:['joinCoachFailedTitle','joinCoachFailedBody','warning']
      };
      const pair=map[stage]||map[Object.keys(map)[0]], coach=q(`[data-coach="${role}"]`);
      if (!coach) return;
      q(`[data-coach-title="${role}"]`).textContent=t(pair[0]); q(`[data-coach-body="${role}"]`).textContent=t(pair[1]); coach.dataset.tone=pair[2]; const help=q(`[data-webrtc-troubleshoot="${role}"]`);if(help)help.hidden=stage!=='failed';
    }
    function setStep(role, step) {
      const view=q(`[data-webrtc-view="${role}"]`); if(!view)return;
      view.querySelectorAll('[data-step]').forEach(el=>{const n=Number(el.dataset.step);el.classList.toggle('is-done',n<step);el.classList.toggle('is-active',n===step);});
    }
    function setStatus(role, text, tone='default') {
      const dot=q(`[data-status-dot="${role}"]`), label=q(`[data-status-text="${role}"]`); if(!dot||!label)return;
      dot.dataset.tone=tone; label.textContent=text;
    }
    function emitState(role, phase, extra={}) { if(typeof options.onStateChange==='function') options.onStateChange({role,phase,...extra}); }
    function showView(name) { qa('[data-webrtc-view]').forEach(el=>el.hidden=el.dataset.webrtcView!==name); }

    function base64Url(bytes) { let binary=''; const chunk=0x8000; for(let i=0;i<bytes.length;i+=chunk) binary+=String.fromCharCode(...bytes.subarray(i,i+chunk)); return btoa(binary).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,''); }
    function fromBase64Url(value) { const base=String(value).replace(/-/g,'+').replace(/_/g,'/'); const padded=base+'='.repeat((4-base.length%4)%4); const binary=atob(padded), out=new Uint8Array(binary.length); for(let i=0;i<binary.length;i++)out[i]=binary.charCodeAt(i); return out; }
    async function compressBytes(bytes) { if(typeof CompressionStream!=='function')return null; const stream=new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip')); return new Uint8Array(await new Response(stream).arrayBuffer()); }
    async function decompressBytes(bytes) { if(typeof DecompressionStream!=='function')throw new Error('gzip unsupported'); const stream=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')); return new Uint8Array(await new Response(stream).arrayBuffer()); }
    async function encodeSignal(description) { const raw=new TextEncoder().encode(JSON.stringify({v:1,type:description.type,sdp:description.sdp})); const zipped=await compressBytes(raw); if(zipped&&zipped.length+8<raw.length)return `${options.payloadPrefix}.g.${base64Url(zipped)}`; return `${options.payloadPrefix}.j.${base64Url(raw)}`; }
    async function decodeSignal(code) { const parts=String(code||'').trim().split('.'); if(parts.length!==3||parts[0]!==options.payloadPrefix)throw new Error('bad signal'); let bytes=fromBase64Url(parts[2]); if(parts[1]==='g')bytes=await decompressBytes(bytes); else if(parts[1]!=='j')throw new Error('bad signal encoding'); const data=JSON.parse(new TextDecoder().decode(bytes)); if(data.v!==1||!data.type||!data.sdp)throw new Error('bad signal payload'); return {type:data.type,sdp:data.sdp}; }
    function makeTransferPages(code) { const chunks=[]; for(let i=0;i<code.length;i+=options.qrChunkSize)chunks.push(code.slice(i,i+options.qrChunkSize)); const session=randomSession(); return chunks.map((chunk,index)=>`${options.qrPrefix}.${session}.${index+1}.${chunks.length}.${chunk}`); }

    function parseIceCandidates(sdp) {
      return String(sdp||'').split(/\r?\n/).filter(line=>line.startsWith('a=candidate:')).map(line=>{ const match=line.match(/^a=candidate:\S+\s+\d+\s+(\S+)\s+\d+\s+(\S+)\s+\d+\s+typ\s+(\S+)(?:.*?\stcptype\s+(\S+))?/i); if(!match)return{protocol:'?',address:'',type:'?',tcpType:''}; return {protocol:String(match[1]||'?').toUpperCase(),address:String(match[2]||''),type:String(match[3]||'?').toLowerCase(),tcpType:String(match[4]||'').toLowerCase()}; });
    }
    function addressKind(address) { const value=String(address||'').toLowerCase(); if(value.endsWith('.local'))return'mDNS'; if(value.includes(':'))return'IPv6'; return value?'IPv4':'?'; }
    function summarizeIce(sdp) { const groups=new Map(), candidates=parseIceCandidates(sdp); for(const c of candidates){const key=[c.protocol,c.type,addressKind(c.address),c.tcpType].filter(Boolean).join(' ');groups.set(key,(groups.get(key)||0)+1);} return {count:candidates.length,details:Array.from(groups.entries()).map(([key,count])=>`${key} ×${count}`).join(', ')}; }
    function stateLabel(value) { const key={new:'stateNew',gathering:'stateGathering',complete:'stateComplete',checking:'stateChecking',connected:'stateConnected',completed:'stateCompleted',connecting:'stateConnecting',disconnected:'stateDisconnected',failed:'stateFailed',closed:'stateClosed'}[value]; return key?t(key):String(value||'—'); }
    function candidateReportLabel(report) { if(!report)return'—'; const protocol=String(report.protocol||'?').toUpperCase(), type=String(report.candidateType||'?'), kind=addressKind(report.address||report.ip||''); const tcp=report.tcpType?` ${report.tcpType}`:''; return `${protocol} ${type} ${kind}${tcp}`; }
    function statCounter(report,key) { const value=Number(report?.[key]); return Number.isFinite(value)&&value>0?value:0; }
    function classifyCandidatePairStats(summary, pc) {
      if(!pc?.remoteDescription)return'';
      if(!summary.available)return'diagPairFailed';
      if(!['failed'].includes(pc.iceConnectionState)&&!['failed'].includes(pc.connectionState))return'';
      if(summary.selectedLabel&&summary.responsesReceived>0)return'diagRouteLostAfterConnected';
      if(summary.total===0)return'diagRouteNoPairs';
      if(summary.succeeded>0&&!summary.selectedLabel)return'diagRouteSucceededNotSelected';
      if(!summary.hasCounters)return'diagPairFailed';
      if(summary.requestsSent===0&&summary.requestsReceived===0)return'diagRouteNoChecks';
      if(summary.requestsReceived>0&&summary.responsesSent===0)return'diagRouteInboundNoReply';
      if(summary.requestsSent>0&&summary.responsesReceived===0&&summary.requestsReceived===0)return'diagRouteOutboundNoReply';
      if(summary.requestsSent>0&&summary.responsesReceived===0&&summary.requestsReceived>0&&summary.responsesSent>0)return'diagRouteAsymmetric';
      if(summary.responsesReceived>0)return'diagRouteChecksResponded';
      return'diagPairFailed';
    }
    async function candidatePairDiagnostics(pc) {
      const empty={available:false,total:0,succeeded:0,checking:0,failed:0,requestsSent:0,responsesReceived:0,requestsReceived:0,responsesSent:0,hasCounters:false,selectedLabel:'',rttMs:null};
      if(!pc||pc.signalingState==='closed')return empty;
      try{
        const stats=await pc.getStats(), map=new Map(), pairs=[];stats.forEach(r=>map.set(r.id,r));stats.forEach(r=>{if(r.type==='candidate-pair')pairs.push(r);});
        let selected=null;stats.forEach(r=>{if(r.type==='transport'&&r.selectedCandidatePairId)selected=map.get(r.selectedCandidatePairId)||selected;});if(!selected)selected=pairs.find(r=>r.state==='succeeded'&&r.nominated)||null;
        const summary={...empty,available:true,total:pairs.length};
        for(const pair of pairs){
          if(pair.state==='succeeded')summary.succeeded+=1;else if(pair.state==='failed')summary.failed+=1;else summary.checking+=1;
          for(const key of ['requestsSent','responsesReceived','requestsReceived','responsesSent']){if(Object.prototype.hasOwnProperty.call(pair,key))summary.hasCounters=true;summary[key]+=statCounter(pair,key);}
        }
        if(selected){summary.selectedLabel=`${candidateReportLabel(map.get(selected.localCandidateId))} ↔ ${candidateReportLabel(map.get(selected.remoteCandidateId))}`;const rtt=Number(selected.currentRoundTripTime);if(Number.isFinite(rtt)&&rtt>=0)summary.rttMs=Math.round(rtt*1000);}
        return summary;
      }catch{return empty;}
    }
    async function updateDiagnostics(role, pc, extra={}) {
      const el=q(`[data-diagnostic="${role}"]`); if(!el||!pc)return;
      const local=summarizeIce(pc.localDescription?.sdp), remote=summarizeIce(pc.remoteDescription?.sdp), freshPairStats=await candidatePairDiagnostics(pc), bucket=state[role];
      const meaningfulPairStats=freshPairStats.available&&(freshPairStats.total>0||freshPairStats.hasCounters||Boolean(freshPairStats.selectedLabel));
      if(meaningfulPairStats)bucket.lastPairStats={...freshPairStats};
      const useLastPairStats=!meaningfulPairStats&&['failed','disconnected'].includes(pc.iceConnectionState)&&bucket.lastPairStats;
      const pairStats=useLastPairStats?bucket.lastPairStats:freshPairStats;
      const lines=[`${t('diagGather')}: ${stateLabel(pc.iceGatheringState)}`,`${t('diagLocal')}: ${local.count}${local.details?` · ${local.details}`:''}`];
      if(pc.remoteDescription)lines.push(`${t('diagRemote')}: ${remote.count}${remote.details?` · ${remote.details}`:''}`);
      lines.push(`${t('diagIce')}: ${stateLabel(pc.iceConnectionState)}`,`${t('diagPeer')}: ${stateLabel(pc.connectionState)}`);
      if(pc.remoteDescription){
        lines.push(`${t('diagPair')}: ${pairStats.selectedLabel||t('diagNoPair')}${pairStats.rttMs!==null?` · ${pairStats.rttMs} ms`:''}${useLastPairStats?` · ${t('diagLastObserved')}`:''}`);
        if(pairStats.total>0)lines.push(`${t('diagPairTests')}: ${pairStats.total} · ${t('diagPairSuccess')} ${pairStats.succeeded} / ${t('diagPairChecking')} ${pairStats.checking} / ${t('diagPairFailedCount')} ${pairStats.failed}`);
        if(pairStats.hasCounters)lines.push(`${t('diagConnectivity')}: ${t('diagSent')} ${pairStats.requestsSent} / ${t('diagRepliesReceived')} ${pairStats.responsesReceived} · ${t('diagReceived')} ${pairStats.requestsReceived} / ${t('diagRepliesSent')} ${pairStats.responsesSent}`);
      }
      let reasonKey='';
      if(extra.note)lines.push(extra.note);
      else if(local.count===0&&pc.iceGatheringState==='complete')lines.push(t('diagNoLocal'));
      else if(pc.remoteDescription&&remote.count===0)lines.push(t('diagNoRemote'));
      else if(pc.remoteDescription)reasonKey=classifyCandidatePairStats(pairStats,pc);
      if(reasonKey)lines.push(`${t('diagLikelyCause')}: ${t(reasonKey)}`);
      const failed=['failed','disconnected'].includes(pc.iceConnectionState)||['failed','disconnected'].includes(pc.connectionState);
      el.hidden=false;el.classList.toggle('is-warning',Boolean(extra.warning)||(local.count===0&&pc.iceGatheringState==='complete')||(pc.remoteDescription&&remote.count===0)||failed);el.textContent=lines.join('\n');
    }

    function iceError(code) { const e=new Error(code);e.code=code;return e; }
    function iceMessage(error) { if(error?.code==='ICE_GATHERING_ABORTED')return t('connectionClosed'); if(error?.code==='ICE_GATHERING_TIMEOUT')return t('iceTimeout'); if(error?.code==='ICE_NO_LOCAL_CANDIDATES')return t('noLocal'); if(error?.code==='ICE_NO_REMOTE_CANDIDATES')return t('noRemote'); return t('failed'); }
    function waitForIceComplete(role, pc) { if(pc.iceGatheringState==='complete')return Promise.resolve(); return new Promise((resolve,reject)=>{let done=false;const cleanup=()=>{clearTimeout(timer);['icegatheringstatechange','icecandidate','signalingstatechange','iceconnectionstatechange','connectionstatechange'].forEach(type=>pc.removeEventListener(type,check));};const finish=()=>{if(done)return;done=true;cleanup();resolve();};const fail=code=>{if(done)return;done=true;cleanup();reject(iceError(code));};const check=()=>{void updateDiagnostics(role,pc);if(pc.iceGatheringState==='complete')finish();else if(pc.signalingState==='closed')fail('ICE_GATHERING_ABORTED');else if(pc.iceConnectionState==='failed'||pc.connectionState==='failed')fail('ICE_PRECONNECT_FAILED');};const timer=setTimeout(()=>fail('ICE_GATHERING_TIMEOUT'),options.iceGatherTimeoutMs);['icegatheringstatechange','icecandidate','signalingstatechange','iceconnectionstatechange','connectionstatechange'].forEach(type=>pc.addEventListener(type,check));check();}); }

    function isCurrentPc(role, pc, attempt) { const bucket=state[role]; return !state.destroyed && bucket.pc===pc && bucket.attempt===attempt; }
    function stopDiagnosticPolling(role) { const bucket=state[role];if(bucket.diagnosticTimer)clearInterval(bucket.diagnosticTimer);bucket.diagnosticTimer=0;bucket.diagnosticBusy=false; }
    function startDiagnosticPolling(role,pc,attempt) { stopDiagnosticPolling(role);const bucket=state[role];bucket.diagnosticTimer=setInterval(()=>{if(!isCurrentPc(role,pc,attempt)){stopDiagnosticPolling(role);return;}if(bucket.diagnosticBusy)return;bucket.diagnosticBusy=true;Promise.resolve(updateDiagnostics(role,pc)).finally(()=>{if(state[role]===bucket)bucket.diagnosticBusy=false;});},1000); }
    function createPeer(role, attempt) {
      const pc=new RTCPeerConnection({iceServers:[]});
      state[role].pc=pc;
      const guard=()=>isCurrentPc(role,pc,attempt);
      pc.addEventListener('icegatheringstatechange',()=>{if(guard())void updateDiagnostics(role,pc);});
      pc.addEventListener('iceconnectionstatechange',()=>{if(!guard())return;void updateDiagnostics(role,pc);if(pc.iceConnectionState==='failed')void handleConnectionState(role,'failed',pc,attempt);});
      pc.addEventListener('connectionstatechange',()=>{if(!guard())return;void updateDiagnostics(role,pc);void handleConnectionState(role,pc.connectionState,pc,attempt);});
      const api={ role, pc, createDataChannel(label,init){const ch=pc.createDataChannel(label,init);bindChannel(role,ch,pc,attempt);return ch;}, bindChannel(ch){bindChannel(role,ch,pc,attempt);} };
      if(typeof options.onPeerCreated==='function')options.onPeerCreated(api);
      startDiagnosticPolling(role,pc,attempt);
      return pc;
    }
    function bindChannel(role, channel, pc, attempt) {
      const bucket=state[role];
      const current=()=>isCurrentPc(role,pc,attempt);
      if(!current()){try{channel.close();}catch{}return;}
      if(!bucket.channel&&channel.label===options.dataChannelLabel)bucket.channel=channel;
      channel.addEventListener('open',()=>{if(!current()){try{channel.close();}catch{}return;}if(!bucket.channel)bucket.channel=channel;if(typeof options.onChannel==='function')options.onChannel({role,pc,channel});if(pc.connectionState==='connected')markConnected(role,pc,attempt);});
      channel.addEventListener('message',event=>{if(current()&&typeof options.onMessage==='function')options.onMessage({role,pc,channel,data:event.data,event});});
      channel.addEventListener('close',()=>{if(current()&&bucket.channel===channel)bucket.channel=null;});
    }
    function markConnected(role, pc, attempt) {
      if(!isCurrentPc(role,pc,attempt))return;
      const bucket=state[role];
      if(options.createDefaultChannel!==false&&(!bucket.channel||bucket.channel.readyState!=='open'))return;
      if(bucket.everConnected)return;
      bucket.everConnected=true;stopDiagnosticPolling(role);state.connected=true;setStep(role,3);setStatus(role,t('connected'),'active');q(`[data-connected="${role}"]`).hidden=false;setCoach(role,role==='host'?'checking':'answer');q('[data-fullscreen]').hidden=true;emitState(role,'connected',{pc,channel:bucket.channel});if(typeof options.onConnected==='function')options.onConnected({role,pc,channel:bucket.channel});stopScanner();stopQrCycles();
    }
    async function handleConnectionState(role, connectionState, pc, attempt) {
      if(!isCurrentPc(role,pc,attempt))return; const bucket=state[role];
      if(connectionState==='connected'){markConnected(role,pc,attempt);return;}
      if(connectionState==='disconnected'){setStatus(role,t('disconnected'),'warning');emitState(role,'disconnected',{pc});if(typeof options.onDisconnected==='function')options.onDisconnected({role,pc,temporary:true});return;}
      if(connectionState==='failed'){
        if(role==='join'&&!bucket.everConnected&&bucket.pendingOffer){void scheduleJoinRegeneration();return;}
        stopDiagnosticPolling(role);setStatus(role,t('failed'),'warning');setCoach(role,'failed');void updateDiagnostics(role,pc,{warning:true});emitState(role,'failed',{pc});if(typeof options.onDisconnected==='function')options.onDisconnected({role,pc,temporary:false});return;
      }
      if(connectionState==='closed'){setStatus(role,t('closed'));emitState(role,'closed',{pc});}
      else if(connectionState==='connecting')setStatus(role,t('checking'),'warning');
    }

    function closePc(role) { const bucket=state[role], pc=bucket.pc; stopDiagnosticPolling(role);bucket.pc=null;bucket.channel=null;bucket.everConnected=false;bucket.failureHandling=false;if(pc){try{pc.getSenders?.().forEach(()=>{});}catch{}try{pc.close();}catch{}} }
    function resetHost({keepView=false}={}) { state.host.attempt+=1; closePc('host');state.host.offerCode='';state.host.answerApplied=false;state.connected=false;stopQr('host');stopScanner();q('[data-host-offer-code]').value='';q('[data-host-answer-input]').value='';q('[data-action="host-copy"]').disabled=true;q('[data-action="host-scan-answer"]').disabled=true;q('[data-action="host-apply-answer"]').disabled=true;q('[data-connected="host"]').hidden=true;q('[data-diagnostic="host"]').hidden=true;setStep('host',1);setCoach('host','offer');setStatus('host',t('stateNew'));renderQrPlaceholder('host',t('offerPlaceholder'));if(!keepView)showView('chooser'); }
    function resetJoin({preserveOffer=false,preserveRetry=false,keepView=false}={}) { state.join.attempt+=1; closePc('join');state.connected=false;stopQr('join');stopScanner();state.join.answerCode='';state.join.answerState=preserveOffer&&state.join.pendingOffer?'prepare':'idle';if(!preserveOffer)state.join.pendingOffer=null;if(!preserveRetry)state.join.autoRetryCount=0;if(state.join.autoRetryTimer)clearTimeout(state.join.autoRetryTimer);state.join.autoRetryTimer=0;q('[data-join-answer-code]').value='';q('[data-join-answer]').hidden=true;q('[data-connected="join"]').hidden=true;q('[data-diagnostic="join"]').hidden=true;q('[data-join-scan]').hidden=Boolean(state.join.pendingOffer);q('[data-join-prepare]').hidden=!state.join.pendingOffer;setStep('join',state.join.pendingOffer?2:1);setCoach('join',state.join.pendingOffer?'prepare':'scan');setStatus('join',t('stateNew'));if(!keepView)showView('chooser'); }
    function resetAll() { resetHost({keepView:true});resetJoin({keepView:true});state.role='';showView('chooser'); }

    async function startHost() { resetJoin({keepView:true});state.role='host';showView('host');applyLanguage();await createHostOffer(); }
    async function createHostOffer() {
      resetHost({keepView:true});state.role='host';showView('host');setCoach('host','offer');const attempt=++state.host.attempt;setStatus('host',t('creatingOffer'),'warning');q('[data-action="host-create"]').disabled=true;emitState('host','creating-offer');
      let pc=null;
      try {
        pc=createPeer('host',attempt);state.host.pc=pc;
        if(options.createDefaultChannel!==false){const ch=pc.createDataChannel(options.dataChannelLabel,options.dataChannelInit);state.host.channel=ch;bindChannel('host',ch,pc,attempt);}
        await pc.setLocalDescription(await pc.createOffer());setStatus('host',t('waitingIce'),'warning');await updateDiagnostics('host',pc);await waitForIceComplete('host',pc);if(!isCurrentPc('host',pc,attempt))return;if(summarizeIce(pc.localDescription?.sdp).count===0)throw iceError('ICE_NO_LOCAL_CANDIDATES');state.host.offerCode=await encodeSignal(pc.localDescription);q('[data-host-offer-code]').value=state.host.offerCode;q('[data-action="host-copy"]').disabled=false;q('[data-action="host-scan-answer"]').disabled=false;setStatus('host',t('offerReady'),'active');setStep('host',2);setCoach('host','offer');state.qr.hostPages=makeTransferPages(state.host.offerCode);state.qr.hostIndex=0;await showQr('host');startQrCycle('host');emitState('host','offer-ready',{pc});
      } catch(error) {
        if(pc&&!isCurrentPc('host',pc,attempt))return;const message=iceMessage(error);if(pc)await updateDiagnostics('host',pc,{warning:true,note:message});setStatus('host',message,'warning');setCoach('host','failed');emitState('host','offer-failed',{error});notify(message,'warning');closePc('host');
      } finally { q('[data-action="host-create"]').disabled=false; }
    }

    async function acceptJoinOffer(code) { resetJoin({keepView:true});state.role='join';showView('join');try{const remote=await decodeSignal(code);if(remote.type!=='offer')throw new Error('not offer');if(summarizeIce(remote.sdp).count===0)throw iceError('ICE_NO_REMOTE_CANDIDATES');state.join.pendingOffer=remote;state.join.answerState='prepare';state.join.autoRetryCount=0;q('[data-join-scan]').hidden=true;q('[data-join-prepare]').hidden=false;q('[data-join-answer]').hidden=true;setStep('join',2);setCoach('join','prepare');setStatus('join',t('prepareTitle'),'warning');const remoteSummary=summarizeIce(remote.sdp),el=q('[data-diagnostic="join"]');el.hidden=false;el.classList.remove('is-warning');el.textContent=`${t('diagRemote')}: ${remoteSummary.count}${remoteSummary.details?` · ${remoteSummary.details}`:''}`;emitState('join','offer-accepted',{remote});}catch(error){const message=String(error?.code||'').startsWith('ICE_')?iceMessage(error):t('invalidSignal');setStatus('join',message,'warning');setCoach('join','failed');notify(message,'warning');}}

    async function createJoinAnswer({auto=false}={}) {
      if(!state.join.pendingOffer)return;if(!auto)state.join.autoRetryCount=0;const remote=state.join.pendingOffer;const attempt=++state.join.attempt;closePc('join');state.join.failureHandling=false;state.join.answerCode='';state.join.answerState='preparing';q('[data-join-prepare]').hidden=true;q('[data-join-answer]').hidden=false;renderQrPlaceholder('join',auto?t('regeneratingAnswer'):t('creatingAnswer'));setStatus('join',auto?t('regeneratingAnswer'):t('creatingAnswer'),'warning');setCoach('join','answer');q('[data-action="join-create-answer"]').disabled=true;emitState('join','creating-answer',{auto});
      let pc=null;
      try {
        pc=createPeer('join',attempt);state.join.pc=pc;pc.addEventListener('datachannel',event=>bindChannel('join',event.channel,pc,attempt));await pc.setRemoteDescription(remote);await updateDiagnostics('join',pc);if(summarizeIce(pc.remoteDescription?.sdp).count===0)throw iceError('ICE_NO_REMOTE_CANDIDATES');await pc.setLocalDescription(await pc.createAnswer());setStatus('join',t('waitingIce'),'warning');await updateDiagnostics('join',pc);await waitForIceComplete('join',pc);if(!isCurrentPc('join',pc,attempt))return;if(summarizeIce(pc.localDescription?.sdp).count===0)throw iceError('ICE_NO_LOCAL_CANDIDATES');if(['failed','closed'].includes(pc.iceConnectionState)||['failed','closed'].includes(pc.connectionState))throw iceError('ICE_PRECONNECT_FAILED');state.join.answerCode=await encodeSignal(pc.localDescription);q('[data-join-answer-code]').value=state.join.answerCode;state.join.answerState='ready';state.qr.joinPages=makeTransferPages(state.join.answerCode);state.qr.joinIndex=0;await showQr('join');startQrCycle('join');setStatus('join',t('answerReady'),'active');setStep('join',2);setCoach('join','answer');emitState('join','answer-ready',{pc});
      } catch(error) {
        if(pc&&!isCurrentPc('join',pc,attempt))return;if(String(error?.code||'').startsWith('ICE_')&&state.join.pendingOffer&&!state.join.everConnected){await scheduleJoinRegeneration();return;}const message=String(error?.code||'').startsWith('ICE_')?iceMessage(error):t('invalidSignal');if(pc)await updateDiagnostics('join',pc,{warning:true,note:message});setStatus('join',message,'warning');setCoach('join','failed');notify(message,'warning');
      } finally { if(state.join.attempt===attempt)q('[data-action="join-create-answer"]').disabled=false; }
    }
    async function scheduleJoinRegeneration() { if(!state.join.pendingOffer||state.join.everConnected||state.join.failureHandling)return;state.join.failureHandling=true;if(state.join.autoRetryCount>=options.answerAutoRetryLimit){resetJoin({preserveOffer:true,preserveRetry:true,keepView:true});q('[data-join-prepare]').hidden=false;setCoach('join','failed');setStatus('join',t('retryExhausted'),'warning');notify(t('retryExhausted'),'warning');return;}state.join.autoRetryCount+=1;state.join.attempt+=1;closePc('join');state.join.failureHandling=true;stopQr('join');q('[data-join-answer]').hidden=false;renderQrPlaceholder('join',t('regeneratingAnswer'));setStatus('join',t('answerAutoRetry'),'warning');notify(t('answerAutoRetry'),'warning');if(state.join.autoRetryTimer)clearTimeout(state.join.autoRetryTimer);state.join.autoRetryTimer=setTimeout(()=>{state.join.autoRetryTimer=0;void createJoinAnswer({auto:true});},options.answerAutoRetryDelayMs); }

    async function applyHostAnswer(code) { const pc=state.host.pc;if(!pc)return;const attempt=state.host.attempt;let applied=false;try{const remote=await decodeSignal(code);if(remote.type!=='answer')throw new Error('not answer');await pc.setRemoteDescription(remote);applied=true;if(!isCurrentPc('host',pc,attempt))return;if(summarizeIce(pc.remoteDescription?.sdp).count===0)throw iceError('ICE_NO_REMOTE_CANDIDATES');state.host.answerApplied=true;setCoach('host','checking');setStatus('host',t('checking'),'warning');setStep('host',3);await updateDiagnostics('host',pc);emitState('host','answer-applied',{pc});setTimeout(()=>{if(isCurrentPc('host',pc,attempt)&&!state.host.everConnected){setCoach('host','slow');setStatus('host',t('hostCoachSlowTitle'),'warning');void updateDiagnostics('host',pc,{warning:true});}},7000);}catch(error){const message=String(error?.code||'').startsWith('ICE_')?iceMessage(error):t('invalidSignal');if(applied&&isCurrentPc('host',pc,attempt)){await updateDiagnostics('host',pc,{warning:true,note:message});setStatus('host',message,'warning');setCoach('host','failed');closePc('host');}notify(message,'warning');}}

    async function ensureQrLibrary() { if(typeof window.qrcode==='function')return window.qrcode;if(!window.StandaloneAssets?.loadClassicScript)throw new Error('StandaloneAssets unavailable');await window.StandaloneAssets.loadClassicScript(options.qrDependencyId,options.qrAssetKey,'qrcode');if(typeof window.qrcode!=='function')throw new Error('qrcode global unavailable');return window.qrcode; }
    async function renderQr(target,text) { const factory=await ensureQrLibrary(),qr=factory(0,'L');qr.addData(text,'Byte');qr.make();target.innerHTML=qr.createSvgTag({cellSize:3,margin:12,scalable:true,alt:language==='ja'?'接続用QRコード':'Connection QR code'}); }
    function renderQrPlaceholder(role,text) { q(`[data-qr="${role}"]`).innerHTML=`<div class="app-webrtc-qr-placeholder">${escapeHtml(text)}</div>`;q(`[data-qr-progress="${role}"]`).textContent='—'; }
    async function showQr(role,index=null) { const pages=role==='host'?state.qr.hostPages:state.qr.joinPages;if(!pages.length)return;const key=role==='host'?'hostIndex':'joinIndex';if(index!==null)state.qr[key]=(index+pages.length)%pages.length;const i=state.qr[key];await renderQr(q(`[data-qr="${role}"]`),pages[i]);q(`[data-qr-progress="${role}"]`).textContent=`${i+1} / ${pages.length}`;if(!q('[data-fullscreen]').hidden&&q('[data-fullscreen]').dataset.role===role){await renderQr(q('[data-fullscreen-qr]'),pages[i]);q('[data-fullscreen-progress]').textContent=`${i+1} / ${pages.length}`;}}
    function stopQr(role){const timerKey=role==='host'?'hostTimer':'joinTimer';if(state.qr[timerKey])clearInterval(state.qr[timerKey]);state.qr[timerKey]=0;}
    function stopQrCycles(){stopQr('host');stopQr('join');}
    function startQrCycle(role){stopQr(role);const pages=role==='host'?state.qr.hostPages:state.qr.joinPages;if(pages.length<2)return;const timerKey=role==='host'?'hostTimer':'joinTimer',delay=role==='host'?options.offerQrCycleMs:options.answerQrCycleMs;state.qr[timerKey]=setInterval(()=>{const key=role==='host'?'hostIndex':'joinIndex';void showQr(role,state.qr[key]+1);},delay);}
    function stepQr(role,delta){stopQr(role);const key=role==='host'?'hostIndex':'joinIndex';void showQr(role,state.qr[key]+delta).finally(()=>startQrCycle(role));}
    async function openFullscreen(role){const pages=role==='host'?state.qr.hostPages:state.qr.joinPages;if(!pages.length)return;q('[data-fullscreen]').hidden=false;q('[data-fullscreen]').dataset.role=role;await showQr(role);}

    function scannerElements(role){return {panel:q(`[data-scanner-panel="${role}"]`),video:q(`[data-scan-video="${role}"]`),canvas:q(`[data-scan-canvas="${role}"]`),resolution:q(`[data-scan-resolution="${role}"]`),progress:q(`[data-scan-progress="${role}"]`),cameraField:q(`[data-camera-field="${role}"]`),cameraSelect:q(`[data-camera-select="${role}"]`),chunks:q(`[data-scan-chunks="${role}"]`)};}
    async function ensureScannerDecoder(role) { if(state.scanner.decoder)return state.scanner.decoder;if('BarcodeDetector'in window){try{const formats=typeof BarcodeDetector.getSupportedFormats==='function'?await BarcodeDetector.getSupportedFormats():['qr_code'];if(formats.includes('qr_code')){const detector=new BarcodeDetector({formats:['qr_code']});state.scanner.decoder=async video=>(await detector.detect(video))[0]?.rawValue||'';return state.scanner.decoder;}}catch{}}if(typeof window.jsQR!=='function'){if(!window.StandaloneAssets?.loadClassicScript)throw new Error('StandaloneAssets unavailable');await window.StandaloneAssets.loadClassicScript(options.decoderDependencyId,options.decoderAssetKey,'jsQR');}if(typeof window.jsQR!=='function')throw new Error('jsQR unavailable');const canvas=scannerElements(role).canvas;state.scanner.canvasCtx=canvas.getContext('2d',{willReadFrequently:true});state.scanner.decoder=async video=>{if(!video.videoWidth||!video.videoHeight)return'';const scale=Math.min(1,1280/video.videoWidth),w=Math.max(320,Math.round(video.videoWidth*scale)),h=Math.max(240,Math.round(video.videoHeight*scale));if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}state.scanner.canvasCtx.drawImage(video,0,0,w,h);const image=state.scanner.canvasCtx.getImageData(0,0,w,h);return window.jsQR(image.data,w,h,{inversionAttempts:'attemptBoth'})?.data||'';};return state.scanner.decoder; }
    async function openCamera(role,deviceId='',generation=state.scanner.generation) {
      const requestId=++state.scanner.cameraRequestId;
      if(state.scanner.stream)state.scanner.stream.getTracks().forEach(track=>track.stop());
      state.scanner.stream=null;
      const els=scannerElements(role),videoConstraints={width:{ideal:1920},height:{ideal:1080},frameRate:{ideal:15,max:30}};
      if(deviceId)videoConstraints.deviceId={exact:deviceId};else if(role==='join')videoConstraints.facingMode={ideal:'environment'};
      const stream=await navigator.mediaDevices.getUserMedia({video:videoConstraints,audio:false});
      const current=()=>!state.destroyed&&state.scanner.generation===generation&&state.scanner.cameraRequestId===requestId&&state.scanner.mode===role;
      if(!current()){stream.getTracks().forEach(track=>track.stop());return false;}
      state.scanner.stream=stream;els.video.srcObject=stream;
      await els.video.play();
      if(!current())return false;
      const track=stream.getVideoTracks()[0],settings=track.getSettings?.()||{};
      els.resolution.textContent=format(t('resolution'),{width:settings.width||els.video.videoWidth||'—',height:settings.height||els.video.videoHeight||'—'});
      try{const caps=track.getCapabilities?.()||{},advanced={};if(caps.focusMode?.includes?.('continuous'))advanced.focusMode='continuous';await track.applyConstraints({width:{ideal:Math.min(1920,caps.width?.max||1920)},height:{ideal:Math.min(1080,caps.height?.max||1080)},advanced:Object.keys(advanced).length?[advanced]:[]});}catch{}
      if(!current())return false;
      const devices=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput');
      if(!current())return false;
      els.cameraSelect.innerHTML='';
      devices.forEach((d,i)=>{const o=document.createElement('option');o.value=d.deviceId;o.textContent=d.label||`Camera ${i+1}`;if(d.deviceId===track.getSettings?.().deviceId)o.selected=true;els.cameraSelect.append(o)});
      els.cameraField.hidden=devices.length<2;
      return true;
    }
    function renderChunks(role,total,parts){const bar=scannerElements(role).chunks;if(!total){bar.innerHTML='';return;}bar.innerHTML=Array.from({length:total},(_,i)=>`<span class="app-webrtc-scan-chunk${parts.has(i+1)?' is-done':''}"></span>`).join('');}
    function parseTransferQr(role,raw){if(raw.startsWith(`${options.payloadPrefix}.`))return{complete:raw};const prefix=options.qrPrefix.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),match=new RegExp(`^${prefix}\\.([a-z0-9]+)\\.(\\d+)\\.(\\d+)\\.(.+)$`,'i').exec(raw);if(!match)return null;const [,session,indexText,totalText,chunk]=match,index=Number(indexText),total=Number(totalText);if(index<1||total<1||index>total||total>20)return null;if(state.scanner.session!==session){state.scanner.session=session;state.scanner.total=total;state.scanner.parts=new Map();scannerElements(role).progress.textContent=format(t('pagesReady'),{total});renderChunks(role,total,state.scanner.parts);}if(state.scanner.total!==total)return null;state.scanner.parts.set(index,chunk);renderChunks(role,total,state.scanner.parts);scannerElements(role).progress.textContent=format(t('chunks'),{read:state.scanner.parts.size,total});if(state.scanner.parts.size===total){let full='';for(let i=1;i<=total;i++){if(!state.scanner.parts.has(i))return null;full+=state.scanner.parts.get(i);}return{complete:full};}return{partial:true};}
    async function startScanner(role) {
      if(!navigator.mediaDevices?.getUserMedia){notify(t('cameraUnsupported'),'warning');return;}
      stopScanner();const generation=state.scanner.generation;
      state.scanner.mode=role;
      const current=()=>!state.destroyed&&state.scanner.generation===generation&&state.scanner.mode===role;
      const els=scannerElements(role);
      try{
        state.scanner.session='';state.scanner.total=0;state.scanner.parts=new Map();state.scanner.lastDecode=0;
        els.progress.textContent=t('scanStart');renderChunks(role,0,new Map());els.panel.hidden=false;watchScanGuide(role);
        await ensureScannerDecoder(role);if(!current())return;
        if(!await openCamera(role,'',generation)||!current())return;
        if(role==='host')els.progress.textContent=t('scanReady');
        const tick=async now=>{
          if(!current())return;if(!state.scanner.stream){state.scanner.frame=requestAnimationFrame(tick);return;}
          if(now-state.scanner.lastDecode>180){
            state.scanner.lastDecode=now;
            try{
              const decoder=state.scanner.decoder,raw=decoder?await decoder(els.video):'';
              if(!current())return;
              if(raw){const parsed=parseTransferQr(role,String(raw).trim());if(parsed?.complete){
                if(role==='join'){q('[data-join-offer-input]').value=parsed.complete;notify(t('scanOfferFound'));stopScanner();await acceptJoinOffer(parsed.complete);return;}
                q('[data-host-answer-input]').value=parsed.complete;q('[data-action="host-apply-answer"]').disabled=false;notify(t('scanAnswerFound'));stopScanner();await applyHostAnswer(parsed.complete);return;
              }}
            }catch(error){if(!current())return;}
          }
          if(current())state.scanner.frame=requestAnimationFrame(tick);
        };
        if(current())state.scanner.frame=requestAnimationFrame(tick);
      }catch(error){if(!current())return;console.warn(error);notify(t('cameraFailed'),'warning');stopScanner();}
    }
    function updateScanGuide(frame){const rect=frame.getBoundingClientRect();frame.style.setProperty('--scan-guide-size',Math.max(0,Math.floor(Math.min(rect.width,rect.height)*.76))+'px');}
    function stopScanGuide(){state.scanner.guideObserver?.disconnect();state.scanner.guideObserver=null;if(state.scanner.guideResize){window.removeEventListener('resize',state.scanner.guideResize);state.scanner.guideResize=null;}}
    function watchScanGuide(role){stopScanGuide();const frame=scannerElements(role).video.parentElement,update=()=>updateScanGuide(frame);update();if(window.ResizeObserver){state.scanner.guideObserver=new window.ResizeObserver(update);state.scanner.guideObserver.observe(frame);}else{state.scanner.guideResize=update;window.addEventListener('resize',update);}}
    function stopScanner(){stopScanGuide();state.scanner.generation++;state.scanner.cameraRequestId++;if(state.scanner.frame)cancelAnimationFrame(state.scanner.frame);state.scanner.frame=0;state.scanner.decoder=null;state.scanner.canvasCtx=null;state.scanner.lastDecode=0;if(state.scanner.stream){state.scanner.stream.getTracks().forEach(track=>track.stop());state.scanner.stream=null;}qa('[data-scanner-panel]').forEach(el=>el.hidden=true);qa('[data-scan-video]').forEach(video=>video.srcObject=null);state.scanner.mode='';}

    async function copyText(text){try{if(navigator.clipboard?.writeText)await navigator.clipboard.writeText(text);else{const ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.append(ta);ta.select();document.execCommand('copy');ta.remove();}notify(t('copied'));}catch{notify(t('copyFailed'),'warning');}}
    function updateStatusFromConnection(role){const pc=state[role].pc;if(!pc){setStatus(role,state[role].pendingOffer?t('prepareTitle'):t('stateNew'));return;}if(pc.connectionState==='connected')setStatus(role,t('connected'),'active');else if(pc.connectionState==='failed')setStatus(role,t('failed'),'warning');else if(pc.connectionState==='disconnected')setStatus(role,t('disconnected'),'warning');}

    root.addEventListener('click', event=>{
      const button=event.target.closest('[data-action]');if(!button||!root.contains(button))return;const action=button.dataset.action;
      if(action==='host')void startHost();else if(action==='join'){resetHost({keepView:true});state.role='join';showView('join');applyLanguage();setCoach('join','scan');if(options.autoStartJoinScanner)void startScanner('join');}
      else if(action==='chooser')resetAll();else if(action==='host-create')void createHostOffer();else if(action==='host-copy')void copyText(state.host.offerCode);else if(action==='host-scan-answer'){setCoach('host','answer');void startScanner('host');}
      else if(action==='host-apply-answer')void applyHostAnswer(q('[data-host-answer-input]').value.trim());else if(action==='join-scan-offer'){resetJoin({keepView:true});void startScanner('join');}else if(action==='join-use-offer')void acceptJoinOffer(q('[data-join-offer-input]').value.trim());else if(action==='join-create-answer')void createJoinAnswer();else if(action==='join-copy-answer')void copyText(state.join.answerCode);
      else if(action==='host-prev')stepQr('host',-1);else if(action==='host-next')stepQr('host',1);else if(action==='join-prev')stepQr('join',-1);else if(action==='join-next')stepQr('join',1);else if(action==='host-fullscreen')void openFullscreen('host');else if(action==='join-fullscreen')void openFullscreen('join');else if(action==='close-fullscreen')q('[data-fullscreen]').hidden=true;
      else if(action==='host-stop-camera'||action==='join-stop-camera')stopScanner();else if(action==='disconnect'){closePc(state.role);state.connected=false;q(`[data-connected="${state.role}"]`).hidden=true;setStatus(state.role,t('closed'));emitState(state.role,'closed');}
    });
    root.addEventListener('input',event=>{if(event.target.matches('[data-host-answer-input]'))q('[data-action="host-apply-answer"]').disabled=!event.target.value.trim();});
    root.addEventListener('change',event=>{if(event.target.matches('[data-camera-select]')){const role=event.target.dataset.cameraSelect;state.scanner.mode=role;const generation=state.scanner.generation;void openCamera(role,event.target.value,generation).catch(()=>{if(state.scanner.generation===generation){notify(t('cameraFailed'),'warning');stopScanner();}});}});
    const onKeydown=event=>{if(event.key==='Escape'&&!q('[data-fullscreen]').hidden)q('[data-fullscreen]').hidden=true;};
    document.addEventListener('keydown',onKeydown);

    applyLanguage();showView('chooser');

    const api = {
      setLanguage(value){language=value==='en'?'en':'ja';applyLanguage();},
      language(){return language;},
      startHost(){return startHost();},
      startJoin(){resetHost({keepView:true});resetJoin({keepView:true});state.role='join';showView('join');applyLanguage();setCoach('join','scan');return options.autoStartJoinScanner?startScanner('join'):Promise.resolve();},
      showRoleChooser(){resetAll();},
      send(data){const ch=state[state.role]?.channel;if(!ch||ch.readyState!=='open')throw new Error('DataChannel is not open');ch.send(data);},
      channel(){return state[state.role]?.channel||null;},
      peerConnection(){return state[state.role]?.pc||null;},
      role(){return state.role;},
      close(){resetAll();},
      destroy(){state.destroyed=true;document.removeEventListener('keydown',onKeydown);resetAll();root.replaceChildren();root.classList.remove('app-webrtc-pairing');}
    };
    return api;
  }

  window.AppWebRtcQrPairing = Object.freeze({ mount });
})();
