#pragma once
#include "adapter_endfield/local_solver_process.h"
#include "adapter_endfield/desktop_input.h"
#include "adapter_endfield/companion_session.h"
#include "game/interaction_motion.h"
#include "../../core/include/poser/core/engine_connection.h"
#include "../../engines/awaken/solver_protocol.h"
#include <memory>
#include <filesystem>
#include <string_view>

// A grant owns a private pipe and channel. The network receiver cannot
// write to this channel, even if a browser is still paired independently.
namespace interaction_local {
inline std::atomic<bool> running{false};
inline std::atomic<unsigned> stopEpoch{0};
inline void StopAll() { ++stopEpoch; }

struct View {
  double at=0;
  std::optional<Vec3> observer;
  bool fresh(double now) const {
    return observer && at>0 && now>=at && now-at<=.25;
  }
};

struct MouseHover {
  uint64_t grant=0;
  double at=0;
  int part=-1;
  float x=0,y=0,scale=1,dx=0,dy=0,cx=-1,cy=-1;
  float width=0;
  const char *zone="";
  int cheekSide=0;
  float axisX=0,axisY=0,lateral=0;
};
struct Feedback {
  std::string cue,held,romance,faceGesture;
  uint64_t strokeId=0;
  double cueAt=0;
  bool rigid=false;
  std::string touch;
  bool stroking=false,pulling=false;
  float evade=0;
};
enum class Action { None, Offer, Wave, Nod };
inline const char *RomanceLabel(std::string_view key) {
  if(key=="chin")return u8"托颏对视";
  if(key=="near")return u8"靠近";
  if(key=="kiss")return u8"回吻";
  if(key=="nuzzle")return u8"偏头轻蹭";
  if(key=="heartbeat")return u8"怦然心动";
  if(key=="waist")return u8"缩腰回眸";
  if(key=="pinky")return u8"勾住小指";
  return nullptr;
}
inline const char *TouchLabel(std::string_view zone) {
  static constexpr std::pair<std::string_view,const char*> labels[]={
    {"ear",u8"耳朵"},{"tail",u8"尾巴"},
    {"hair",u8"头发"},{"forehead",u8"额头"},{"cheek",u8"脸颊"},{"lips",u8"嘴唇"},
    {"chin",u8"下巴"},{"neck",u8"颈部"},{"collar",u8"锁骨"},{"chest",u8"胸口"},
    {"belly",u8"腹部"},{"waist",u8"腰部"},{"shoulder",u8"肩膀"},{"upperArm",u8"上臂"},
    {"elbow",u8"手肘"},{"forearm",u8"前臂"},{"palm",u8"手掌"},{"fingers",u8"指尖"},
    {"thigh",u8"大腿"},{"knee",u8"膝盖"},{"shin",u8"小腿"},{"boot",u8"脚踝"}
  };
  for(const auto &[name,label]:labels) if(name==zone) return label;
  return u8"触摸";
}
// Only carry the editable character card across an in-place solver change.
// A new pipe needs its own dialogue epoch and explicit opt-in for chat/audio.
struct RoleCard {
  decltype(companion::Link::name) name{};
  decltype(companion::Link::persona) persona{};
  explicit RoleCard(companion::Link &from) {
    std::lock_guard lock(from.mutex);
    std::memcpy(name,from.name,sizeof(name));
    std::memcpy(persona,from.persona,sizeof(persona));
  }
  void restore(companion::Link &to) const {
    std::lock_guard lock(to.mutex);
    if(to.closed) return;
    std::memcpy(to.name,name,sizeof(name));
    std::memcpy(to.persona,persona,sizeof(persona));
  }
  ~RoleCard() {
    SecureZeroMemory(name,sizeof(name));
    SecureZeroMemory(persona,sizeof(persona));
  }
};
// Only the two bundled, allowlisted Node scripts implement the private
// dialogue extension. Attach it after the generic motion request boundary.
class LocalPipe {
  Process child_;
  companion::Link &link_;
public:
  explicit LocalPipe(companion::Link &link) : link_(link) {}
  bool start(const std::wstring &path) { return child_.start(path); }
  const char *error() const { return child_.error(); }
  bool receive(std::string &line, unsigned ms) { return child_.receive(line,ms); }
  bool send(interaction::Json motion) {
    link_.attach(motion);
    return child_.send(motion.dump());
  }
};

struct Session : poser::EngineConnection {
  explicit Session(bool useEngine=false)
      : EngineConnection(stopEpoch,{4000,500,2.0}), engine(useEngine) {}
  const bool engine;
  std::string engineVersion; // Published once, before ready.
  interaction::DoubleBuffer<MouseHover> hover;
  interaction::DoubleBuffer<Feedback> feedback;
  std::atomic<unsigned> anchors{0};
  std::atomic<int> gait{0};
  std::atomic<bool> guidedWalking{false};
  std::atomic<bool> invite{true},fear{false},aversion{false};
  // This opt-in is private to the current actor grant. Never serialize it
  // into the character card or restore it when restarting the solver.
  std::atomic<uint64_t> romanceGrant{0};
  std::atomic<Action> action{Action::None};
  std::shared_ptr<companion::Link> mind=std::make_shared<companion::Link>();
  interaction::Channel bus;
  // Desktop camera callbacks run outside the temporary VR render pass.
  // Keep their samples separate so a restored camera cannot hide the HMD.
  interaction::DoubleBuffer<View> views,vrViews;
  std::atomic<bool> useDesktop{false};
  interaction::DoubleBuffer<interaction::desktop::Vision> vision;
  interaction::DoubleBuffer<interaction::desktop::Perception> perception;
  uint64_t lastTouch=0;
  std::atomic<bool> observing{false},observingVr{false};
  interaction::DoubleBuffer<std::string> state;
  void attachEngine(interaction::Json &packet,const MouseHover &p,uint64_t grant,double now) {
    using namespace interaction;
    if(!engine) return;
    const bool wary=fear.load();
    const int selected=gait.load();
    packet["gait"]=selected==2?"C":selected==1?"B":"A";
    packet["behavior"]={{"invite",invite.load()},{"fear",wary},{"aversion",wary && aversion.load()}};
    if(grant && !wary && !cancelled() && romanceGrant.load()==grant)
      packet["behavior"]["adultRomance"]=true;
    // Consume once per private tick. No commands survive an expired grant.
    const auto requested=action.exchange(Action::None);
    if(grant && !cancelled() && requested!=Action::None)
      packet["action"]=requested==Action::Offer?"offer":requested==Action::Wave?"wave":"nod";
    packet["pointer"]=nullptr;
    if(!grant || p.grant!=grant || !(p.at>0 && now>=p.at && now-p.at<=.25) ||
       p.part < -1 || p.part>=grab::HandleCount(true,true) ||
       !(p.scale>0) || !std::isfinite(p.scale) || !std::isfinite(p.x) || !std::isfinite(p.y) ||
       !std::isfinite(p.dx) || !std::isfinite(p.dy) || !std::isfinite(p.cx) || !std::isfinite(p.cy)) return;
    packet["pointer"]={{"part",p.part<0?Json(nullptr):Json(grab::Name(grab::Part(p.part)))},
                       {"x",p.x},{"y",p.y},{"scale",p.scale},{"dx",p.dx},{"dy",p.dy},
                       {"cx",p.cx},{"cy",p.cy},{"width",p.width},{"zone",p.zone?p.zone:""}};
    auto &pointer=packet["pointer"];
    if(p.cheekSide==1 || p.cheekSide==-1) pointer["cheekSide"]=p.cheekSide;
    if(std::abs(std::hypot(p.axisX,p.axisY)-1.f)<.001f && std::abs(p.lateral)<=1.f)
      pointer["surface"]={p.axisX,p.axisY,p.lateral};
  }
  void readEngine(const interaction::Json &pose,Feedback &reaction,double now) {
    using namespace interaction;
    guidedWalking=pose.value("guidedWalking",false);
    const auto &points=pose.at("anchors");
    if(!points.is_array()) throw std::runtime_error("invalid engine anchors");
    unsigned mask=0;
    for(const auto &point:points) {
      const auto &part=point.at("part");
      for(int i=0;i<grab::HandleCount(true);++i)
        if(grab::CanLift(grab::Part(i)) && part==grab::Name(grab::Part(i))) mask|=1u<<i;
    }
    anchors=mask;
    const auto cue=pose.value("cue",std::string{});
    if(!cue.empty()) {reaction.cue=cue;reaction.cueAt=now;}
    reaction.romance=pose.value("romance",std::string{});
    reaction.faceGesture=pose.value("faceGesture",std::string{});
    reaction.strokeId=pose.value("strokeId",uint64_t{0});
    reaction.held=pose.contains("held") && pose.at("held").is_string()
                    ?pose.at("held").get<std::string>():std::string{};
    reaction.rigid=pose.value("rigid",false);
    reaction.evade=pose.value("evade",0.f);
    const auto touch=pose.find("touch");
    const bool hit=touch!=pose.end() && touch->is_object();
    reaction.touch=hit?touch->value("zone",std::string{}):std::string{};
    reaction.stroking=hit && touch->value("stroke",false);
    reaction.pulling=pose.value("pulling",false);
    feedback.publish(reaction);
  }
  void attachObserver(interaction::Json &packet,const View &camera,const View &head,double now) {
    const bool vr=head.fresh(now);
    const auto &sample=vr?head:camera;
    if(sample.fresh(now)) {
      const auto &p=*sample.observer;
      packet["observer"]={p.x,p.y,p.z};
    } else packet["observer"]=nullptr;
    observing=!packet["observer"].is_null();
    observingVr=vr;
  }
  void attachDesktop(interaction::Json &packet,const interaction::desktop::Perception &p,
                     uint64_t grant,double now) {
    if(!useDesktop || observingVr || !grant || p.grant!=grant || now<p.at || now-p.at>.25) return;
    if(p.observer) {
      const auto &v=*p.observer;
      packet["observer"]={v.x,v.y,v.z};
      observing=true;
    }
    auto &d=packet["desktop"];
    auto bone=[](int i)->interaction::Json {
      if(i>=0 && i<4) return interaction::grab::Name(interaction::grab::Part(i));
      return nullptr;
    };
    d["notice"]=bone(p.notice);
    d["touch"]=nullptr;
    if(p.touchId && p.touchId!=lastTouch && now>=p.touchAt && now-p.touchAt<=.25) {
      lastTouch=p.touchId;
      d["touch"]=bone(p.touch);
    }
    if(p.looking) d["looking"]=*p.looking;
    else d["looking"]=nullptr;
  }
  void run(const std::wstring &script) {
    using namespace interaction;
    LocalPipe process(*mind);
    Receiver receiver(bus,1,true,engine);
    if (!connect(process,script,[&](const std::string &line) {
      const auto hello=Json::parse(line);
      engineVersion=ValidateSolverHello(hello,engine);
      if(!ReadHello(hello,"000000").hasFullBody())
        throw std::runtime_error("invalid local skeleton");
      receiver.message(hello,"000000",Now());
      if(!bus.grabSession.load()) throw std::runtime_error("missing grab support");
    })) return;
    grab::Stream stream(/*local=*/true,engine);
    Json events=Json::array();
    View view,head;
    MouseHover pointer;
    Feedback reaction;
    desktop::Perception sensed;
    const double started=Now();
    while(!cancelled()) {
      views.read(view);
#ifndef POSER_DESKTOP_ONLY
      vrViews.read(head);
#endif
      const double now=Now();
      const double heartbeat=(std::max)(view.at,head.at);
      const auto grant=bus.accepting.load();
      const auto step=poll(now,started,heartbeat,grant);
      if(step==Step::End) return;
      if(step==Step::Wait) {Process::wait(4);continue;}
      auto send=[&](Json packet) {
        if(packet.at("type")=="grab") {
          events.push_back(std::move(packet));
          return true;
        }
        packet["events"]=std::move(events);
        events=Json::array();
        attachObserver(packet,view,head,now);
        if(engine) {
          hover.read(pointer);
          attachEngine(packet,pointer,grant,now);
        }
        if(useDesktop.load()) {
          desktop::Vision input;
          if(readVision(input)) vision.publish(input);
          perception.read(sensed);
          attachDesktop(packet,sensed,grant,now);
        }
        return exchange(process,std::move(packet),grant,bus.accepting,[&](const std::string &line) {
          const auto pose=ReadSolverReply(line,now);
          // Only this pipe verifies the echoed tick against the host clock.
          receiver.message(pose,"000000",Now(),/*verifiedHostTime=*/true);
          if(engine) readEngine(pose,reaction,now);
          if(pose.contains("mind")) mind->receive(pose.at("mind"));
          state.publish(pose.value("state",std::string{}));
        });
      };
      if(!stream.pump(bus.grabs,grant,now,send)) return;
      Process::wait(unsigned(std::clamp(stream.waitMicros(Now())/1000L,1L,16L)));
    }
  }
};

// Hold the module for this worker only. Stop requests never wait for pipe
// traffic, the child, or a thread join while the game holds the pose lock.
struct StartArgs {
  std::shared_ptr<Session> session;
  HMODULE module=nullptr;
  std::wstring script;
};
inline DWORD WINAPI Worker(void *value) {
  HMODULE module=nullptr;
  {
    std::unique_ptr<StartArgs> args(static_cast<StartArgs*>(value));
    module=args->module;
    auto &s=*args->session;
    try {s.run(args->script);}
    catch(const std::exception &e) {s.error=e.what();}
    catch(...) {s.error="solver failed";}
    s.mind->close();
    s.complete();
  }
  running=false;
  FreeLibraryAndExitThread(module,0);
}
inline std::shared_ptr<Session> Start(const std::wstring &script) {
  auto session=std::make_shared<Session>(std::filesystem::path(script).filename()==L"engine-solver.mjs");
  auto args=std::make_unique<StartArgs>(StartArgs{session,nullptr,script});
  if(running.exchange(true)) return {};
  if(!GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS,
      reinterpret_cast<LPCWSTR>(&Worker),&args->module)) {running=false;return {};}
  auto *raw=args.release();
  HANDLE thread=CreateThread(nullptr,0,Worker,raw,0,nullptr);
  if(!thread) {
    FreeLibrary(raw->module);delete raw;running=false;return {};
  }
  CloseHandle(thread);
  return session;
}
} // namespace interaction_local
