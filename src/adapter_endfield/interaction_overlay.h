#pragma once
#include "interaction/grab_projection.h"
#include "interaction/grab_stream.h"
#include "adapter_endfield/interaction_mouse_lift.h"
#include "adapter_endfield/interaction_touch.h"

// DrawPoserGuiJob transfers ImGui to the admitted game callback. Only
// copied world points and the fixed orientation go to the active transport.
namespace interaction_overlay {
using namespace interaction::grab;
struct Handle {
  Part part;
  int role;
  const char *label;
};
// The actual shoulders are the upper arm origins. The clavicle origins in
// the game rig are almost coincident at the neck.
constexpr Handle handles[] = {
  {Part::LeftHand,17,u8"左手腕"}, {Part::RightHand,18,u8"右手腕"},
  {Part::LeftShoulder,13,u8"左肩"}, {Part::RightShoulder,14,u8"右肩"},
  {Part::Hips,0,u8"腰"}, {Part::Head,10,u8"头部"},
  {Part::LeftElbow,15,u8"左肘"}, {Part::RightElbow,16,u8"右肘"},
  {Part::LeftKnee,3,u8"左膝"}, {Part::RightKnee,4,u8"右膝"},
  {Part::LeftAnkle,5,u8"左脚踝"}, {Part::RightAnkle,6,u8"右脚踝"},
  {Part::Chest,8,u8"胸部"}
};
static_assert(std::size(handles)==HandleCount(true,true));
static_assert([] {
  for(int i=0;i<HandleCount(true,true);++i) if(int(handles[i].part)!=i) return false;
  return true;
}(), "Keep the public handle prefix and the local extension in Part order");
struct Grip {
  Drag plane{};
  Event event{};
  MouseLift lift{};
  float depth=0;
  float lastX=0,lastY=0;
  int index=-1;
  int detail=-1;
  int detailPart=-1;
  bool pullingCheek=false;
  float startX=0,startY=0;
  Vec3 right{},up{};
};
static Grip grip;
static PinClick lastPinClick;
static uint64_t nextId=0;
static bool Ready() {
  const auto &s=interaction_pose_service::s_binding;
  return !s.vrGrip.active() && s.animator && s.control.grab && !s.poseSession.releasing() && s.poseSession.displayed() &&
      s.control.grant==interaction_pose_service::ActiveBus().accepting.load() &&
      interaction_pose_service::ActiveBus().connected.load()==s.control.session && !FirstPersonView();
}
static bool Focused() {
  const HWND foreground=GetForegroundWindow();
  return foreground && (foreground==g_gameHwnd || foreground==g_guiHwnd) &&
      !IsIconic(g_gameHwnd);
}
static bool AltHeld() {return (GetAsyncKeyState(VK_MENU)&0x8000)!=0;}
static void Publish(Phase phase,bool cancel=false) {
  auto &event=grip.event;
  event.phase=phase;
  event.cancelled=cancel;
  event.at=interaction::Now();
  auto &binding=interaction_pose_service::s_binding;
  const bool queued=Supports(event.part,bool(binding.local),binding.local && binding.local->engine) &&
      interaction_pose_service::ActiveBus().grabs.push(event);
  if (queued && binding.control.grant==event.grant && phase==Phase::Start) ++binding.grabStarts;
  if (!queued || phase==Phase::End) {
    if(grip.detail>=0 && binding.control.grant==event.grant){
      if(cancel || !queued)binding.detail.cancel();
      else binding.detail.release();
    }
    grip={};
  }
}
static void Cancel() {
  lastPinClick={};
  if (grip.event.grant!=interaction_pose_service::s_binding.control.grant) {grip={};return;}
  if (grip.index>=0) Publish(Phase::End,true);
}
static void Maintain() {
  // Handles-only mode skips Draw unless Alt is down. Check Esc here so
  // clearing anchors does not require the Windows Alt+Esc shortcut.
  static bool escDown=false;
  const bool pressed=(GetAsyncKeyState(VK_ESCAPE)&0x8000)!=0;
  auto &s=interaction_pose_service::s_binding;
  const bool engine=s.local && s.local->engine;
  const bool active=(engine || grip.index>=0) && Ready() && Focused();
  if(pressed && !escDown && engine && active && !g_inputWantsText.load() &&
      !s.desktop.freeView && !s.desktop.hands.active()) {
    Cancel();
    Event clear{};
    clear.grant=s.control.grant;
    clear.at=interaction::Now();
    clear.phase=Phase::End;
    clear.anchor=Anchor::Clear;
    s.local->bus.grabs.push(clear);
  }
  escDown=pressed;
  const bool capture=active && AltHeld();
  if(engine && !capture) {
    // With panels hidden there is no Draw on Alt-up or loss of focus.
    // Clear the previous sample before the worker can infer a long hover.
    s.local->hover.publish({});
    lastPinClick={};
  }
  if (grip.index>=0 && (!capture ||
      grip.event.grant!=interaction_pose_service::s_binding.control.grant ||
      interaction::Now()-grip.event.at>.25)) Cancel();
}
static void Draw(bool reuseRigCamera,const interaction_view::Frame *frame) {
  g_inputHoverGizmo=false;
  g_inputDragging=false;
  TakeLeftClick();
  Maintain();
  auto &s=interaction_pose_service::s_binding;
  auto &o=s.overlay;
  o={};
  o.at=interaction::Now();
  o.joints=reuseRigCamera?g_jointCount:0;
  o.focused=Focused();
  o.alt=AltHeld();
  o.cursor=g_cursorFreeNow;
  const bool engine=s.local && s.local->engine;
  if (!interaction_pose_service::SameActor() || (s.local && !frame) ||
      (!frame && !reuseRigCamera && !GetCameraViewProj(g_viewM,g_projM))) {
    if(engine) s.local->hover.publish({});
    Cancel();
    return;
  }
  o.camera=frame?(frame->manager?"game":"main"):g_rigCameraSource;
  // Alt and cursor state gate input only. Passive markers use the same
  // camera as the rig, even when the game's mouse is currently locked.
  const bool desktopBusy=s.desktop.enabled && (s.desktop.hands.active() ||
      (s.desktop.tracking && !(engine && s.touchOnly && o.alt)));
  const bool interactive=o.focused && o.alt && o.cursor && !desktopBusy;
  if (!interactive) Cancel();
  auto &io=ImGui::GetIO();
  Camera camera{g_viewM,g_projM,io.DisplaySize.x,io.DisplaySize.y};
  if(frame) camera=frame->camera(io.DisplaySize.x,io.DisplaySize.y);
  const ImVec2 mouse=io.MousePos;
  const float scale=std::clamp(io.DisplaySize.y/1080.f,.9f,1.8f);
  interaction::grab::detail::Projection viewport;
  const bool blocked=!interactive || io.WantCaptureMouse || ImGui::IsWindowHovered(ImGuiHoveredFlags_AnyWindow) ||
      (engine && (!viewport.prepare(camera) || !viewport.covers(mouse.x,mouse.y)));
  const int count=HandleCount(bool(s.local),engine);
  const bool touchOnly=engine && s.touchOnly;
  // Hidden pins must not steal a touch from the actual skin underneath.
  const unsigned anchors=engine && !touchOnly?s.local->anchors.load():0;
  interaction_touch::Point hitPoints[interaction_touch::Count]{};
  interaction_touch::Hit hit{};
  interaction_rig::Contact contact{};
  auto fixed=[anchors](int i){return i>=0 && (anchors&(1u<<i))!=0;};
  ImVec2 screen[std::size(handles)]{};
  Vec3 world[std::size(handles)]{};
  bool visible[std::size(handles)]{};
  bool draggable[std::size(handles)]{};
  float nearest=16.f*scale;
  float ppm[std::size(handles)]{};
  int hover=-1;
  for (int i=0;i<count;++i) {
    const int index=s.mapper.profile().roles[handles[i].role];
    if (index<0 || index>=int(s.bones.size())) continue;
    const auto &bone=s.bones[index];
    if(fixed(i) && s.fixedWorld[i]) {
      // Re-grab the stationary goal even when the arm cannot reach it.
      world[i]=*s.fixedWorld[i];
    } else if(frame) {
      if(index>=int(frame->points.size()) || !frame->points[index]) continue;
      world[i]=*frame->points[index];
    } else {
      if (!UnityObjAlive(bone.transform)) continue;
      world[i]=GetBoneWorldPos(bone.transform);
    }
    draggable[i]=bone.pose.ownsRotation() && !interaction_pose_service::Locked(bone.transform);
    if (!project(camera,world[i],screen[i].x,screen[i].y,engine?&ppm[i]:nullptr)) continue;
    visible[i]=true;
    ++o.visible;
    if (!draggable[i]) continue;
    ++o.draggable;
    if (blocked) continue;
    if(engine) {
      const auto *v=camera.view;
      const float depth=-float(double(world[i].x)*v[2]+double(world[i].y)*v[6]+double(world[i].z)*v[10]+v[14]);
      hitPoints[i]={screen[i].x,screen[i].y,ppm[i],depth,true};
      continue;
    }
    const float distance=std::hypot(mouse.x-screen[i].x,mouse.y-screen[i].y);
    // Resolve coincident screen points in camera space (-Z forward).
    // Compare the difference directly to retain precision far from origin.
    bool closer=distance<nearest;
    if (hover>=0 && std::abs(distance-nearest)<.001f) {
      const Vec3 delta=world[i]-world[hover];
      closer=Dot(delta,{camera.view[2],camera.view[6],camera.view[10]})>0;
    }
    if (closer) { nearest=distance;hover=i; }
  }
  if(engine) {
    interaction_local::MouseHover sample{};
    if(!blocked) {
      hit=interaction_touch::Pick(hitPoints,mouse.x,mouse.y,anchors,touchOnly,scale);
      if(frame && !s.rig.sites.empty()){
        std::vector<interaction_touch::Point> sites(frame->points.size());
        for(const auto &site:s.rig.sites){
          const int j=site.index;
          if(j<0 || j>=int(sites.size()) || !frame->points[j])continue;
          auto &p=sites[j];
          const auto v=*frame->points[j];
          if(!project(camera,v,p.x,p.y,&p.ppm))continue;
          const auto *m=camera.view;
          p.depth=-float(double(v.x)*m[2]+double(v.y)*m[6]+double(v.z)*m[10]+m[14]);
          p.active=true;
        }
        contact=interaction_rig::refine(s.rig,sites,hitPoints,hit,mouse.x,mouse.y,touchOnly,anchors);
        hit=contact.hit;
        sample.cheekSide=contact.cheekSide;
        sample.axisX=contact.axisX;sample.axisY=contact.axisY;sample.lateral=contact.lateral;
      }
      hover=hit.index;
      sample.zone=hit.zone;
      sample.width=io.DisplaySize.x;
      sample.grant=s.control.grant;
      sample.at=o.at;
      sample.part=hover;
      sample.x=mouse.x;
      sample.y=mouse.y;
      const int chest=int(Part::Chest);
      if(visible[chest]) {
        sample.cx=screen[chest].x;
        sample.cy=screen[chest].y;
        sample.scale=ppm[chest];
      } else if(visible[int(Part::Hips)]) {
        sample.scale=ppm[int(Part::Hips)];
        sample.cx=screen[int(Part::Hips)].x;
        sample.cy=screen[int(Part::Hips)].y;
      } else if(hover>=0) sample.scale=ppm[hover];
      if(hover>=0) {
        // Keep a single torso scale through a sweep. A scale jump between
        // the hand and chest otherwise resets the approach detector.
        sample.dx=(mouse.x-screen[hover].x)/sample.scale;
        sample.dy=(mouse.y-screen[hover].y)/sample.scale;
      }
    }
    s.local->hover.publish(sample);
  }
  s.maxHandles=(std::max)(s.maxHandles,o.visible);
  auto detailContact=[&]{
    // Capture the screen basis once. Turning the camera or swaying hair
    // underneath a stationary pointer should not stretch the contact.
    if(!grip.event.touchOnly || s.fear) {
      if(grip.detail>=0){s.detail.cancel();grip.detail=-1;}
      return;
    }
    if(grip.detail>=0 && !grip.pullingCheek && hover>=0 &&
       (hover!=grip.detailPart || contact.bone!=grip.detail) &&
       std::hypot(mouse.x-grip.startX,mouse.y-grip.startY)>.055f*ppm[hover]){
      s.detail.release();
      grip.detail=-1;
    }
    if(grip.detail<0 && contact.bone>=0 && hover>=0 && ppm[hover]>0){
      grip.detail=contact.bone;
      grip.detailPart=hover;
      grip.pullingCheek=grip.event.zone && !std::strcmp(grip.event.zone,"cheek");
      grip.startX=mouse.x;grip.startY=mouse.y;
      const auto *m=camera.view;
      grip.right=Norm({m[0],m[4],m[8]})*(1.f/ppm[hover]);
      grip.up=Norm({m[1],m[5],m[9]})*(1.f/ppm[hover]);
    }
    if(grip.detail<0)return;
    const auto delta=grip.right*(mouse.x-grip.startX)+grip.up*(grip.startY-mouse.y);
    s.detail.touch(grip.detail,delta,o.at);
  };
  interaction_local::Feedback response;
  const bool feedback=engine && grip.index>=0 && s.local->feedback.read(response);
  const bool sameStroke=feedback && MouseLift::sameStroke(grip.event.id,response.strokeId);
  const bool clicked=ImGui::IsMouseClicked(0);
  if (grip.index>=0) {
    Vec3 target;
    const bool touch=grip.event.touchOnly;
    const float depthLimit=engine?interaction::EngineTravelRadius:1.5f;
    if(!touch) grip.depth=std::clamp(grip.depth+io.MouseWheel*.09f,-depthLimit,depthLimit);
    if (grip.index>=count || !draggable[grip.index] ||
        (touch && blocked) || (!touch && (!move(grip.plane,camera,mouse.x,mouse.y,target,grip.depth,engine) ||
        Len(target-grip.plane.origin)>(engine?2.f*depthLimit:5.f)))) Cancel();
    else {
      const bool down=ImGui::IsMouseDown(0);
      const bool pinned=grip.lift.pinned;
      if(!touch && (down || engine))
        grip.event.lift=grip.lift.update(o.at,mouse.x,mouse.y,io.MouseWheel,sameStroke);
      const bool mouseMoved=mouse.x!=grip.lastX || mouse.y!=grip.lastY || io.MouseWheel!=0;
      if(!touch && (!engine || mouseMoved) && (!pinned || grip.lift.moved)) grip.event.target=target;
      grip.lastX=mouse.x;grip.lastY=mouse.y;
      if(engine && !touch) {
        grip.event.depth=grip.event.depth || io.MouseWheel!=0;
        if(!down) grip.event.anchor=grip.lift.release(lastPinClick,grip.event.grant,
            grip.event.part,o.at,(GetAsyncKeyState(VK_SHIFT)&0x8000)!=0);
        else if(grip.lift.pinned) grip.event.anchor=Anchor::Pin;
      }
      if(down && touch)detailContact();
      Publish(down ? Phase::Move : Phase::End);
    }
  } else if (hover>=0 && clicked &&
             (touchOnly || begin(grip.plane,camera,world[hover],mouse.x,mouse.y))) {
    grip.index=hover;
    grip.lastX=mouse.x;grip.lastY=mouse.y;
    if(++nextId==0) ++nextId;
    grip.event={s.control.grant,nextId,handles[hover].part,Phase::Start,world[hover],s.visual.sourceToWorld};
    grip.lift.begin(bool(s.local) && !touchOnly,grip.event.part,o.at,mouse.x,mouse.y,io.MouseWheel,engine,fixed(hover));
    grip.event.zone=hit.zone;
    grip.event.touchOnly=touchOnly;
    grip.event.mouse=engine;
    if(touchOnly)detailContact();
    if(grip.lift.pinned) grip.event.anchor=Anchor::Pin;
    Publish(Phase::Start);
  }
  lastPinClick.observe(s.control.grant,anchors,clicked,grip.index);
  g_inputDragging=grip.index>=0;
  g_inputHoverGizmo=hover>=0;
  auto *draw=ImGui::GetBackgroundDrawList();
  const ImU32 shadow=IM_COL32(15,25,32,195), hot=IM_COL32(255,193,82,255);
  const ImU32 pinInk=IM_COL32(54,229,145,255);
  const int selected=grip.index>=0?grip.index:hover;
  const bool sameGrip=feedback && grip.index>=0 && response.held==Name(grip.event.part);
  const EngineMarkers markers{touchOnly || grip.event.touchOnly,s.engineHandles,grip.index>=0,
                              sameGrip && (response.pulling || grip.event.depth),grip.lift.locked};
  auto drawHandle=[&](int i) {
    const bool held=i==grip.index, focus=i==selected;
    const bool pinned=fixed(i);
    if(engine && !markers.handle(held,pinned)) return;
    const ImU32 ink=pinned?pinInk:focus?hot:draggable[i]?IM_COL32(87,255,207,255):IM_COL32(190,194,202,218);
    const float radius=(focus?12.f:9.f)*scale;
    if (held && !grip.event.touchOnly) {
      draw->AddLine(screen[i],mouse,shadow,4*scale);
      draw->AddLine(screen[i],mouse,ink,1.6f*scale);
      draw->AddCircle(mouse,5*scale,ink,20,1.7f*scale);
    }
    draw->AddCircleFilled(screen[i],radius+1.6f*scale,shadow,28);
    draw->AddCircle(screen[i],radius,ink,28,2.2f*scale);
    draw->AddCircleFilled(screen[i],3.f*scale,ink,16);
    if(pinned) draw->AddCircle(screen[i],radius+3.5f*scale,ink,28,1.5f*scale);
    if (focus && !engine) {
      const auto size=ImGui::CalcTextSize(handles[i].label);
      const ImVec2 p(screen[i].x-size.x*.5f,screen[i].y-radius-size.y-8*scale);
      draw->AddRectFilled({p.x-6*scale,p.y-3*scale},{p.x+size.x+6*scale,p.y+size.y+3*scale},shadow,5*scale);
      draw->AddText(p,ink,handles[i].label);
    }
  };
  // Only show grab circles when hovered/selected, and suppress all passive
  // circles while desktop gesture mode is enabled.
  if (!(s.desktop.enabled && !interactive)) {
    const float hoverShow=56.f*scale;
    for (int i=0;i<count;++i) {
      if (!visible[i] || i==selected) continue;
      if (interactive && draggable[i] && (fixed(i) ||
          std::hypot(mouse.x-screen[i].x,mouse.y-screen[i].y)<=hoverShow))
        drawHandle(i);
    }
    if (selected>=0 && visible[selected]) drawHandle(selected);
    if(engine && selected>=0 && markers.label()) {
      const char *label=interaction_local::TouchLabel(hit.zone);
      const char *title=fixed(selected)?handles[selected].label:label;
      const auto size=ImGui::CalcTextSize(title);
      const ImVec2 pos{mouse.x+14*scale,mouse.y-size.y-12*scale};
      draw->AddRectFilled({pos.x-5*scale,pos.y-3*scale},{pos.x+size.x+5*scale,pos.y+size.y+3*scale},shadow,5*scale);
      draw->AddText(pos,touchOnly?pinInk:hot,title);
    }
  }
  // The cursor can stay on screen even when the held bone goes off screen.
  if(engine && !markers.progress(grip.lift.pending,o.at-grip.lift.started,sameStroke)) return;
  if(grip.lift.pending || grip.lift.locked) {
    const float radius=18.f*scale;
    draw->AddCircle(mouse,radius,shadow,36,5*scale);
    if(grip.lift.locked) {
      // The dwell timer is a request. The solver can still reject a new
      // constraint while the character is landing or getting up.
      const bool confirmed=fixed(grip.index);
      const auto ink=confirmed?pinInk:hot;
      draw->AddCircle(mouse,radius,ink,36,3*scale);
      const float progress=grip.lift.pinProgress(o.at);
      if(progress>0 && !grip.lift.pinned) {
        constexpr float pi=3.14159265f;
        draw->PathArcTo(mouse,radius+4*scale,-.5f*pi,(2*progress-.5f)*pi,36);
        draw->PathStroke(pinInk,3*scale);
      }
      const bool lifted=!engine || (sameGrip && response.rigid);
      const char *status=confirmed?u8"已固定":grip.lift.pinned?u8"等待固定":
                         !lifted?u8"等待提拉":progress>0?u8"停留固定":u8"已锁定";
      const ImVec2 pos(mouse.x+radius+6*scale,mouse.y-ImGui::GetFontSize()*.5f);
      draw->AddText({pos.x+1,pos.y+1},shadow,status);
      draw->AddText(pos,ink,status);
    } else if(const float f=grip.lift.progress(o.at); f>0) {
      constexpr float pi=3.14159265f;
      draw->PathArcTo(mouse,radius,-.5f*pi,(2*f-.5f)*pi,36);
      draw->PathStroke(hot,3*scale);
    }
  }
}
} // namespace interaction_overlay
