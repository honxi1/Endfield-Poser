// 独立 UI 方案：插件内置 localhost HTTP 服务器，浏览器访问 http://127.0.0.1:18923
// 获得独立的摆姿控制窗口（画布骨骼小人 + 滑条）。不受游戏内 HUD 的
// 焦点与合成问题。

#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <atomic>
#include <algorithm>
#include "web_server.h"
void Log(const char *fmt,...);
#pragma comment(lib, "ws2_32.lib")

#include <cstdio>
#include <cctype>
#include <cstdlib>
#include <cstring>
#include <string>

#include "game_tasks.h"
#include "http_response.h"
#include "http_request.h"
#include "math/blender_bridge.h"
#include <memory>
#include <thread>

static int g_webPort = 18923;
static std::atomic<bool> g_webRunning = false;
static std::atomic<bool> g_webClosing = false;
static std::atomic<bool> g_webPaused = false;
static void (*g_poseRequestHandler)(poser::HttpResponse &, const std::string &, const std::string &) = nullptr;

static bool SendHttpBytes(SOCKET client, const std::string &bytes) {
  size_t offset=0;
  while(offset<bytes.size()) {
    int sent=send(client,bytes.data()+offset,int((std::min)(bytes.size()-offset,size_t(65536))),0);
    if(sent<=0)return false;
    offset+=size_t(sent);
  }
  return true;
}
#include "interaction_websocket.h"
static void SendHttpResponse(SOCKET client, const poser::HttpResponse &response) {
  const std::string body=response.body();
  const char *reason=response.status==200?"OK":response.status==403?"Forbidden":
    response.status==409?"Conflict":response.status==400?"Bad Request":"Service Unavailable";
  std::string head="HTTP/1.1 "+std::to_string(response.status)+" "+reason+"\r\nContent-Type: "+response.contentType+
    "\r\nAccess-Control-Allow-Origin: *\r\nContent-Length: "+std::to_string(body.size())+
    "\r\nConnection: close\r\n\r\n";
  if(SendHttpBytes(client,head))SendHttpBytes(client,body);
}
static void HandleAttachedRequest(SOCKET client, const std::string &path, const std::string &body) {
  auto response=std::make_shared<poser::HttpResponse>();
  auto &tasks=poser::GameThreadTasks();
  auto job=tasks.submit([response,path,body]() {
    if(g_webClosing.load()||!g_poseRequestHandler) {
      poser::HttpJson(*response,{{"ok",false},{"err","Game runtime is unavailable"}},503);
      return;
    }
    try { g_poseRequestHandler(*response,path,body); }
    catch(const nlohmann::json::exception &) {
      poser::HttpJson(*response,{{"ok",false},{"err","invalid_request"}},400);
    }
  });
  auto state=tasks.wait(job,std::chrono::milliseconds(1000));
  if(state!=poser::GameTasks::State::Completed)
    poser::HttpJson(*response,{{"ok",false},{"err",state==poser::GameTasks::State::Cancelled?
      "game_callback_unavailable":"request_failed"}},503);
  // No pose lock or runtime registration is held during serialization/send.
  SendHttpResponse(client,*response);
}

static bool HostIsLoopback(const std::string &req) {
  const auto header=poser_http::Request::lower(req.substr(0,req.find("\r\n\r\n")));
  size_t at = header.find("\r\nhost:");
  if (at == std::string::npos)
    return true; // 没有 Host 头，按老式请求放行
  const size_t from = at + 7; // "Host:" 之后
  const size_t end = req.find("\r\n", from);
  if (end == std::string::npos || end <= from)
    return true;
  std::string host = req.substr(from, end - from);
  while (!host.empty() && (host.front() == ' ' || host.front() == '\t'))
    host.erase(host.begin());
  while (!host.empty() && (host.back() == ' ' || host.back() == '\t'))
    host.pop_back();
  if (!host.empty() && host[0] == '[') { // [::1]:18923
    size_t rb = host.find(']');
    if (rb != std::string::npos)
      host = host.substr(1, rb - 1);
  } else {
    size_t port = host.find(':');
    if (port != std::string::npos)
      host = host.substr(0, port);
  }
  std::string lower;
  lower.reserve(host.size());
  for (char ch : host)
    lower.push_back((char)tolower((unsigned char)ch));
  return lower.empty() || lower == "127.0.0.1" || lower == "localhost" || lower == "::1";
}
static void HandleClient(SOCKET client, std::thread &interactionWorker, std::atomic<bool> &interactionBusy,
                         std::atomic<bool> &interactionStopping, uint64_t &workerSession) {
  try {
    poser_http::Request request(blender_bridge::MaxPacket);
    char buffer[8192];
    const ULONGLONG deadline=GetTickCount64()+3000;
    while(request.state==poser_http::Request::State::Waiting) {
      const ULONGLONG now=GetTickCount64();
      if(now>=deadline) {request.fail("Request timed out");break;}
      const DWORD remaining=static_cast<DWORD>(deadline-now);
      setsockopt(client,SOL_SOCKET,SO_RCVTIMEO,reinterpret_cast<const char*>(&remaining),sizeof(remaining));
      const int received=recv(client,buffer,sizeof(buffer),0);
      if(received<=0) {request.fail("Incomplete request");break;}
      request.append(buffer,static_cast<size_t>(received));
    }
    const bool blender=request.path.rfind("/api/blender/",0)==0;
    const char *error=nullptr;
    if(request.state!=poser_http::Request::State::Complete)error=request.error.c_str();
    else if(!HostIsLoopback(request.bytes))error="host_not_allowed";
    else if(blender && (request.method!="POST" || request.hasOrigin))error="Use a local Blender POST request";
    else if(!blender && request.body.size()>poser_http::Request::MaxBody)error="Request body too large";
    if(error) {
      poser::HttpResponse response;
      poser::HttpJson(response,{{"ok",false},{"err",error}},400);
      SendHttpResponse(client,response);
    } else if (request.path == "/ws/interaction") {
      const std::string accept = interaction_ws::UpgradeAccept(request);
      if (!accept.empty()) {
        if (interactionWorker.joinable() &&
            (!interactionBusy.load() || workerSession == interaction::Bus().disconnect.load()))
          interactionWorker.join();
        if (interactionBusy.load()) {
          if (interaction_ws::SendUpgrade(client,accept)) interaction_ws::ErrorAndClose(client,"busy");
          closesocket(client);
          return;
        }
        static uint64_t nextSession = 0;
        const auto id = workerSession = ++nextSession;
        interactionBusy.store(true);
        try {
          interactionWorker = std::thread([client, id, accept, wire=request.bytes.substr(request.bodyStart), &interactionBusy, &interactionStopping]() mutable {
            try { interaction_ws::Serve(client,id,accept,std::move(wire),[&interactionStopping] {
              return interactionStopping.load() || g_webPaused.load() || g_webClosing.load();
            }); } catch (...) { Log("[INTERACTION] WebSocket session ended"); }
            closesocket(client);
            interactionBusy.store(false);
          });
        } catch (...) { interactionBusy.store(false); throw; }
        return; // The worker owns the client socket.
      }
      poser::HttpResponse response;
      poser::HttpJson(response,{{"ok",false},{"err","invalid_websocket_upgrade"}},403);
      SendHttpResponse(client,response);
    } else HandleAttachedRequest(client,request.path,request.body);
  } catch (...) {
    Log("[WEB] C++ exception in handler");
  }
  closesocket(client);
}

static DWORD WINAPI WebServerThread(LPVOID) {
  WSADATA wsa;
  if(WSAStartup(MAKEWORD(2,2),&wsa)!=0) {g_webRunning=false;return 0;}
  // This transport thread never registers with or invokes the game runtime.
  SOCKET s = socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (s == INVALID_SOCKET) {
    Log("[WEB] socket failed");
    g_webRunning=false;WSACleanup();return 0;
  }
  int opt = 1;
  setsockopt(s, SOL_SOCKET, SO_REUSEADDR, (const char *)&opt, sizeof(opt));
  sockaddr_in addr = {};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = htons((u_short)g_webPort);
  if (bind(s, (sockaddr *)&addr, sizeof(addr)) != 0) {
    Log("[WEB] bind 127.0.0.1:%d failed (port in use?)", g_webPort);
    closesocket(s);g_webRunning=false;WSACleanup();return 0;
  }
  listen(s, 8);
  Log("[WEB] UI server: http://127.0.0.1:%d", g_webPort);
  std::thread interactionWorker;
  std::atomic<bool> interactionBusy{false}, interactionStopping{false};
  uint64_t workerSession = 0;
  while (!g_webPaused.load() && !g_webClosing.load()) {
    // 非阻塞 accept：500ms 超时轮询，g_webRunning 置假后可干净退出
    fd_set rfds;
    FD_ZERO(&rfds);
    FD_SET(s, &rfds);
    timeval tv = {0, 500000};
    int sel = select(0, &rfds, nullptr, nullptr, &tv);
    if (sel <= 0)
      continue;
    SOCKET c = accept(s, nullptr, nullptr);
    if (c == INVALID_SOCKET)
      break;
    DWORD timeoutMs = 3000;
    setsockopt(c, SOL_SOCKET, SO_RCVTIMEO, reinterpret_cast<const char *>(&timeoutMs), sizeof(timeoutMs));
    setsockopt(c, SOL_SOCKET, SO_SNDTIMEO, reinterpret_cast<const char *>(&timeoutMs), sizeof(timeoutMs));
    // 简单串行处理（够用）
    HandleClient(c,interactionWorker,interactionBusy,interactionStopping,workerSession);
  }
  interactionStopping.store(true);
  closesocket(s);
  if (interactionWorker.joinable()) interactionWorker.join();
  WSACleanup();g_webRunning=false;
  return 0;
}

void StartWebServer() {
  if (g_webClosing.load() || g_webRunning.exchange(true))return;
  g_webPaused=false;
  HANDLE thread=CreateThread(nullptr, 0, WebServerThread, nullptr, 0, nullptr);
  if(thread)CloseHandle(thread);else g_webRunning=false;
}

// 内嵌网页（画布骨骼小人 + 滑条 + 按钮）
void SetPoseRequestHandler(PoseRequestHandler handler) {g_poseRequestHandler=handler;}
void SignalWebServerQuit() {g_webClosing=true;}
void PauseWebServer() {g_webPaused=true;}
bool WebServerIdle() {return !g_webRunning.load();}
const std::string &InteractionPairCode() { return interaction_ws::PairCode(); }

const char *g_poserHtml = R"HTML(<!DOCTYPE html>
<html lang="zh"><head><meta charset="utf-8"><title>Endfield Poser</title>
<style>
body{background:#15171e;color:#e8e8e8;font-family:system-ui;margin:0;display:flex;height:100vh}
#canvasBox{flex:1;position:relative;background:#1b1e29}
canvas{position:absolute;inset:0;width:100%;height:100%}
#side{width:300px;padding:12px;overflow-y:auto;background:#1e2230}
h1{font-size:16px;margin:0 0 8px}
button{margin:2px;padding:6px 10px;background:#3a4260;color:#fff;border:none;border-radius:4px;cursor:pointer}
button:hover{background:#4a5478}
button.on{background:#e8a020}
label{display:block;margin-top:8px;font-size:12px;color:#aaa}
.sl{display:flex;align-items:center;gap:6px}
.sl input{flex:1}
.sl span{width:52px;text-align:right;font-size:12px}
</style></head><body>
<div id="canvasBox"><canvas id="cv"></canvas><div id="tip" style="position:absolute;top:8px;left:8px;font-size:12px;color:#888">点击关节选中，拖动摆姿势</div></div>
<div id="side">
  <h1>Endfield Poser</h1>
  <div><button id="btnFreeze">冻结</button><button id="btnTpose">T-Pose</button><button id="btnReset">复位</button></div>
  <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;color:#aaa"><input type="checkbox" id="chkAcc"> 冻结飘带/裙子/头发（默认不冻结）</label>
  <div style="margin-top:12px"><button id="btnSavePose">保存预设（自动编号）</button></div>
  <div id="poseList" style="font-size:12px;margin-top:6px"></div>
  <div style="font-size:12px;margin-top:6px" id="status">连接中...</div>
  <div id="boneInfo" style="font-size:12px;color:#bbb;margin-top:6px">未选中骨骼</div>
  <label>旋转 X</label><div class="sl"><input type="range" id="rx" min="-180" max="180" step="0.5" value="0"><span id="rxv">0</span></div>
  <label>旋转 Y</label><div class="sl"><input type="range" id="ry" min="-180" max="180" step="0.5" value="0"><span id="ryv">0</span></div>
  <label>旋转 Z</label><div class="sl"><input type="range" id="rz" min="-180" max="180" step="0.5" value="0"><span id="rzv">0</span></div>
  <label>位置 X</label><div class="sl"><input type="range" id="px" min="-3" max="3" step="0.01" value="0"><span id="pxv">0</span></div>
  <label>位置 Y</label><div class="sl"><input type="range" id="py" min="-3" max="3" step="0.01" value="0"><span id="pyv">0</span></div>
  <label>位置 Z</label><div class="sl"><input type="range" id="pz" min="-3" max="3" step="0.01" value="0"><span id="pzv">0</span></div>
</div>
<script>
const API='http://127.0.0.1:18923';
const cv=document.getElementById('cv'),ctx=cv.getContext('2d');
let bones=[],selected=-1,frozen=false,actorKey="";
function fit(){cv.width=cv.clientWidth;cv.height=cv.clientHeight;}
window.addEventListener('resize',fit);fit();
async function post(path,data){
  try{const r=await fetch(API+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,actor_key:actorKey})});return await r.json();}
  catch(e){return {ok:false};}
}
async function refresh(){
  try{
    const r=await fetch(API+'/api/bones');const d=await r.json();
    bones=d.bones||[];actorKey=d.actor_key||"";
    const s=await (await fetch(API+'/api/status')).json();
    if(s.actor_key!==actorKey){bones=[];draw();return;}
    frozen=s.frozen;selected=s.selected;
    document.getElementById('chkAcc').checked=!!s.freeze_accessories;
    document.getElementById('status').textContent=(frozen?'已冻结':'未冻结')+' | 骨骼 '+s.bones+' | 选中 '+(selected>=0?bones[selected]?.name:'无');
    draw();
  }catch(e){document.getElementById('status').textContent='未连接';}
}
function toPanel(p){ // 世界XY -> 画布坐标（正视图，Y翻转）
  let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9;
  for(const b of bones){if(b.x<minX)minX=b.x;if(b.x>maxX)maxX=b.x;if(b.y<minY)minY=b.y;if(b.y>maxY)maxY=b.y;}
  const spanX=(maxX-minX)||1,spanY=(maxY-minY)||1;
  const sc=Math.min((cv.width-40)/spanX,(cv.height-40)/spanY)||1;
  const mx=(minX+maxX)/2,my=(minY+maxY)/2;
  return [cv.width/2+(p.x-mx)*sc, cv.height/2-(p.y-my)*sc, sc, mx, my];
}
function toWorld(px,py){
  let minX=1e9,maxX=-1e9,minY=1e9,maxY=-1e9;
  for(const b of bones){if(b.x<minX)minX=b.x;if(b.x>maxX)maxX=b.x;if(b.y<minY)minY=b.y;if(b.y>maxY)maxY=b.y;}
  const spanX=(maxX-minX)||1,spanY=(maxY-minY)||1;
  const sc=Math.min((cv.width-40)/spanX,(cv.height-40)/spanY)||1;
  const mx=(minX+maxX)/2,my=(minY+maxY)/2;
  return [mx+(px-cv.width/2)/sc, my-(py-cv.height/2)/sc];
}
function draw(){
  ctx.clearRect(0,0,cv.width,cv.height);
  if(!bones.length)return;
  const base=toPanel(bones[0]);
  // 连线
  ctx.strokeStyle='#c0c8dc';ctx.lineWidth=1.5;
  for(const b of bones){
    if(b.parent<0)continue;
    const p=bones[b.parent];if(!p)continue;
    const a=toPanel(p),c=toPanel(b);
    ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(c[0],c[1]);ctx.stroke();
  }
  // 关节点
  for(const b of bones){
    const c=toPanel(b);
    ctx.beginPath();
    ctx.fillStyle=b.i===selected?'#ffc83c':(b.locked?'#ff5a5a':'#78c8ff');
    ctx.arc(c[0],c[1],b.i===selected?6:4,0,Math.PI*2);ctx.fill();
  }
}
// 鼠标
let drag=-1;
function evPos(e){const r=cv.getBoundingClientRect();return [e.clientX-r.left,e.clientY-r.top];}
cv.addEventListener('mousedown',e=>{
  const [mx,my]=evPos(e);let best=-1,bd=20;
  for(const b of bones){const c=toPanel(b);const d=Math.hypot(mx-c[0],my-c[1]);if(d<bd){bd=d;best=b.i;}}
  if(best>=0){
    if(!frozen) post('/api/freeze',{on:true}).then(r=>{frozen=r.frozen;document.getElementById('btnFreeze').textContent=frozen?'解冻':'冻结';});
    selected=best;drag=best;post('/api/select',{i:best});draw();
  }
});
cv.addEventListener('mousemove',e=>{
  if(drag>=0){const [mx,my]=evPos(e);const [wx,wy]=toWorld(mx,my);post('/api/drag',{i:drag,wx,wy});}
});
cv.addEventListener('mouseup',()=>{drag=-1;});
// 滑条：按下拖动时发送增量
function slider(id,axis){
  const el=document.getElementById(id),lab=document.getElementById(id+'v');
  let base=0;
  el.addEventListener('pointerdown',()=>{base=parseFloat(el.value);});
  el.addEventListener('input',()=>{
    const d=parseFloat(el.value)-base;
    lab.textContent=el.value;
    if(selected>=0)post('/api/setrot',{i:selected,axis,d});
  });
}
slider('rx',0);slider('ry',1);slider('rz',2);
document.getElementById('chkAcc').addEventListener('change',e=>{post('/api/freeze',{on:frozen,accessories:e.target.checked});});
function posSlider(id,key){
  const el=document.getElementById(id),lab=document.getElementById(id+'v');
  let base=0;
  el.addEventListener('pointerdown',()=>{base=parseFloat(el.value);});
  el.addEventListener('input',()=>{
    const d=parseFloat(el.value)-base;
    lab.textContent=el.value;
    if(selected>=0)post('/api/setpos',{i:selected,[key]:d});
  });
}
posSlider('px','x');posSlider('py','y');posSlider('pz','z');
async function refreshPoses(){
  try{
    const r=await fetch(API+'/api/poses');const d=await r.json();
    const box=document.getElementById('poseList');
    box.innerHTML='';
    (d.poses||[]).forEach(n=>{
      const row=document.createElement('div');
      row.style.cssText='display:flex;gap:4px;align-items:center;margin-top:2px';
      const span=document.createElement('span');
      span.style.cssText='flex:1;color:#ccc';span.textContent=n;
      const lb=document.createElement('button');
      lb.textContent='载入';lb.style.cssText='padding:2px 6px';
      lb.onclick=()=>post('/api/poses/load',{name:n}).then(()=>refresh());
      const db=document.createElement('button');
      db.textContent='删';db.style.cssText='padding:2px 6px';
      db.onclick=()=>post('/api/poses/delete',{name:n}).then(()=>refreshPoses());
      row.appendChild(span);row.appendChild(lb);row.appendChild(db);
      box.appendChild(row);
    });
  }catch(e){}
}
document.getElementById('btnSavePose').addEventListener('click',()=>{
  post('/api/poses/save',{name:''}).then(()=>refreshPoses());
});
refreshPoses();
document.getElementById('btnFreeze').onclick=async()=>{
  const r=await post('/api/freeze',{on:!frozen});
  frozen=r.frozen;
  document.getElementById('btnFreeze').textContent=frozen?'解冻':'冻结';
};
document.getElementById('btnTpose').onclick=()=>post('/api/tpose',{});
document.getElementById('btnReset').onclick=()=>post('/api/reset',{});
setInterval(refresh,120);
refresh();
</script></body></html>)HTML";
