#pragma once
#include "math/camera_retarget.h"
#include "interaction/grab_stream.h"
#include "../../core/include/poser/core/pose_session.h"
#include "../../core/include/poser/core/pose_timeline.h"
#include <atomic>
#include <chrono>
#include <optional>

namespace interaction {
using Json = nlohmann::json;
class ProtocolError : public std::runtime_error {
public:
  using std::runtime_error::runtime_error;
};
inline Json ErrorMessage(const char *code) { return {{"v",1},{"type","error"},{"code",code}}; }
constexpr size_t MaxBones = 55;
constexpr size_t MaxExpressions = 64;
constexpr double Timeout = .5, FadeTime = .3;
constexpr poser::PoseTiming Timing{Timeout,FadeTime};
constexpr float DefaultTravelRadius = 1.5f, EngineTravelRadius = 5.f;
inline double Now() {
  return std::chrono::duration<double>(std::chrono::steady_clock::now().time_since_epoch()).count();
}

// One writer and one reader. A busy slot is skipped, so neither thread waits
// for the other or accesses an object while it is being modified.
template<class T> class DoubleBuffer {
  struct Slot { std::atomic<bool> busy{false}; T value{}; };
  Slot slots_[2];
  std::atomic<unsigned> latest_{0};
public:
  bool publish(const T &value) {
    unsigned i = latest_.load() ^ 1u;
    auto &slot = slots_[i];
    if (slot.busy.exchange(true)) return false;
    try { slot.value = value; }
    catch (...) { slot.busy.store(false); throw; }
    latest_.store(i);
    slot.busy.store(false);
    return true;
  }
  bool read(T &value) {
    unsigned i = latest_.load();
    auto &slot = slots_[i];
    if (slot.busy.exchange(true)) return false;
    bool current = i == latest_.load();
    try { if (current) value = slot.value; }
    catch (...) { slot.busy.store(false); throw; }
    slot.busy.store(false);
    return current;
  }
};

inline bool SupportedRole(int role) {
  return (role >= 7 && role <= 18) || (role >= 24 && role <= 53);
}
inline bool LowerRole(int role) {
  const auto &roles = camera_pose::LowerRoles;
  return std::find(roles.begin(),roles.end(),role) != roles.end();
}
inline int VrmRole(const std::string &name) {
  // VRM 1 numbers the thumb joints differently from Unity's Humanoid roles.
  if (name == "leftThumbMetacarpal") return 24;
  if (name == "leftThumbProximal") return 25;
  if (name == "rightThumbMetacarpal") return 39;
  if (name == "rightThumbProximal") return 40;
  const auto key = mmd::MotionBoneKey(name);
  for (int role = 0; role < int(MaxBones); ++role)
    if (mmd::SourceRoleKeys(role)[2] == key) return role;
  return -1;
}
struct Skeleton {
  size_t size = 0;
  unsigned accepted = 0;
  double rate = 0;
  std::array<int, MaxBones> roles{}, parents{}, order{};
  std::array<std::array<char, 65>, MaxExpressions> expressions{};
  size_t expressionCount = 0;
  bool hasFullBody() const {
    for (int role = 0; role <= 6; ++role)
      if (std::find(roles.begin(),roles.begin()+size,role) == roles.begin()+size) return false;
    return true;
  }
};
// Private local-solver extension. Both vectors are ankle minus hips, in
// retargeter axes (left +X, up +Y, forward -Z), in metres.
struct FootContacts {
  std::array<Vec3,2> ankle{};
  std::array<bool,2> down{};
};
// Local recovery has vertical support, but no world-space stance lock.
struct FallSupport {
  float hip=0;
  std::array<float,2> lift{},pitch{};
};
// Anatomical left is +1, right is -1. Offsets are metres along the cheek
// surface, so they do not undergo the wire-to-Unity position transform.
struct CheekContact {
  int side=0;
  float reach=0,x=0,y=0;
};
struct Frame {
  uint64_t seq = 0;
  double sourceTime = 0, received = 0;
  std::array<std::optional<Quat>, MaxBones> joints{};
  Vec3 rootPosition{};
  Quat rootRotation{};
  std::array<std::optional<float>, MaxExpressions> expressions{};
  std::optional<FootContacts> feet;
  std::optional<FallSupport> fall;
  float travelRadius = DefaultTravelRadius;
  // Already in the game's world axes. These must follow the rendered
  // timeline, not the newest solver packet published by the worker.
  std::array<std::optional<Vec3>,grab::HandleCount(true)> anchorWorld{};
  // Separate material weight. Does not change the seven VRM expression slots.
  float blushWeight=0;
  // Metres in the secondary driver's body basis (right, up), right bone first.
  std::array<Vec3,2> chestOffset{};
  CheekContact cheekContact{};
};
inline Quat UnityRotation(const Json &value) {
  auto q = camera_pose::ReadQuaternion(value);
  return {q.x, -q.y, -q.z, q.w};
}
inline Vec3 UnityPosition(const Json &value, float radius=DefaultTravelRadius) {
  if (!value.is_array() || value.size() != 3) throw std::runtime_error("bad_position");
  Vec3 v{-value[0].get<float>(), value[1].get<float>(), value[2].get<float>()};
  const auto n = Len(v);
  if (!std::isfinite(n)) throw std::runtime_error("bad_position");
  return n > radius ? v * (radius / n) : v;
}

inline Skeleton ReadHello(const Json &j, const std::string &pair) {
  if (!j.is_object() || !j.contains("v") || !j.at("v").is_number_integer() || j.at("type") != "hello" ||
      !j.at("source").is_string() ||
      j.at("source").get<std::string>().empty() || !j.at("version").is_string())
    throw ProtocolError("invalid_hello");
  if (j.at("v") != 1) throw ProtocolError("unsupported_version");
  if (pair.empty() || !j.contains("pair") || j.at("pair") != pair)
    throw ProtocolError("invalid_pair");
  const auto &s = j.at("skeleton"), &bones = s.at("bones"), &parents = s.at("parents");
  if (s.at("rest") != "normalized" || !s.at("id").is_string() ||
      !bones.is_array() || !parents.is_array() || bones.empty() ||
      bones.size() > MaxBones || bones.size() != parents.size())
    throw std::runtime_error("invalid_skeleton");
  const auto &expressions = j.at("expressions");
  if (!expressions.is_array() || expressions.size() > MaxExpressions)
    throw std::runtime_error("invalid_expressions");
  Skeleton result;
  result.rate = j.at("rate").get<double>();
  if (!std::isfinite(result.rate) || result.rate < 1 || result.rate > 120)
    throw std::runtime_error("invalid_rate");
  result.size = bones.size();
  std::set<std::string> expressionNames;
  for (const auto &value : expressions) {
    const auto name = value.get<std::string>();
    if (name.empty() || name.size() > 64 || name.find('\0') != name.npos ||
        !expressionNames.insert(name).second)
      throw std::runtime_error("invalid_expression_name");
    std::copy(name.begin(),name.end(),result.expressions[result.expressionCount++].begin());
  }
  std::set<std::string> names;
  std::set<int> roles;
  for (size_t i = 0; i < result.size; ++i) {
    const auto name = bones[i].get<std::string>();
    if (!parents[i].is_number_integer() || name.empty() || name.size() > 64 || !names.insert(name).second)
      throw std::runtime_error("invalid_bone");
    const auto parent = parents[i].get<int64_t>();
    if (parent < -1 || parent >= int64_t(result.size)) throw std::runtime_error("invalid_parent");
    result.parents[i] = int(parent);
    const int role = VrmRole(name);
    result.roles[i] = SupportedRole(role) || LowerRole(role) ? role : -1;
    if (result.roles[i] >= 0 && !roles.insert(role).second) throw std::runtime_error("duplicate_role");
    if (SupportedRole(role)) ++result.accepted;
  }
  if (!result.accepted) throw std::runtime_error("no_supported_bones");
  std::array<int, MaxBones> marks{};
  size_t count = 0;
  auto visit = [&](auto &&self, int i) -> void {
    if (i < 0 || marks[i] == 2) return;
    if (marks[i] == 1) throw std::runtime_error("cyclic_skeleton");
    marks[i] = 1;
    self(self, result.parents[i]);
    marks[i] = 2;
    result.order[count++] = i;
  };
  for (size_t i = 0; i < result.size; ++i) visit(visit, int(i));
  return result;
}
inline Frame ReadPose(const Json &j, const Skeleton &skel, double now, bool local=false, bool engine=false) {
  const auto &seq = j.at("seq"), &rot = j.at("rot"), &root = j.at("root"), &expr = j.at("expr");
  if (j.at("v") != 1 || !seq.is_number_unsigned() || !rot.is_array() ||
      rot.size() > skel.size || !expr.is_object() || expr.size() > MaxExpressions)
    throw std::runtime_error("invalid_pose");
  Frame f;
  f.seq = seq.get<uint64_t>();
  f.sourceTime = j.at("t").get<double>();
  if (!std::isfinite(f.sourceTime) || f.sourceTime < 0) throw std::runtime_error("invalid_time");
  f.received = now;
  for (size_t i = 0; i < rot.size(); ++i)
    if (!rot[i].is_null()) f.joints[i] = UnityRotation(rot[i]);
  // Only a private Engine session can extend travel or supply world pins.
  // The public protocol and legacy local solver retain their v1 bounds.
  if(local && engine) {
    f.travelRadius=EngineTravelRadius;
    if(const auto it=j.find("blush");it!=j.end()) {
      if(!it->is_number()) throw std::runtime_error("invalid_blush_weight");
      const auto value=it->get<double>();
      if(!(value>=0 && value<=1)) throw std::runtime_error("invalid_blush_weight");
      f.blushWeight=static_cast<float>(value);
    }
    if(const auto it=j.find("chestOffset");it!=j.end()) {
      if(!it->is_array() || it->size()!=4) throw std::runtime_error("invalid_chest_offset");
      auto axis=[&](size_t i) {
        const auto &v=it->at(i);
        if(!v.is_number()) throw std::runtime_error("invalid_chest_offset");
        const double x=v.get<double>();
        if(!(std::abs(x)<=.024)) throw std::runtime_error("invalid_chest_offset");
        return static_cast<float>(x);
      };
      // The Engine uses anatomical left for +X. The secondary rig uses right.
      for(size_t n=0;n<2;++n) f.chestOffset[n]={-axis(2*n),axis(2*n+1),0};
    }
    if(const auto it=j.find("cheekContact");it!=j.end()) {
      if(!it->is_array() || it->size()!=4 ||
         !std::all_of(it->begin(),it->end(),[](const Json &v){return v.is_number();}))
        throw std::runtime_error("invalid_cheek_contact");
      const double side=it->at(0).get<double>(),reach=it->at(1).get<double>();
      const double x=it->at(2).get<double>(),y=it->at(3).get<double>();
      if(!(std::abs(side)==1 && reach>=0 && reach<=1 && std::abs(x)<=.012 && std::abs(y)<=.012))
        throw std::runtime_error("invalid_cheek_contact");
      f.cheekContact={int(side),float(reach),float(x),float(y)};
    }
    if(const auto it=j.find("anchors");it!=j.end()) {
      if(!it->is_array()) throw std::runtime_error("invalid_anchors");
      for(const auto &anchor:*it) {
        if(!anchor.contains("world")) continue;
        const auto &part=anchor.at("part"), &point=anchor.at("world");
        for(int i=0;i<grab::HandleCount(true);++i) {
          if(!grab::CanLift(grab::Part(i)) || part!=grab::Name(grab::Part(i))) continue;
          if(f.anchorWorld[i] || !point.is_array() || point.size()!=3 ||
             !point[0].is_number() || !point[1].is_number() || !point[2].is_number())
            throw std::runtime_error("invalid_anchor_world");
          const Vec3 p{point[0].get<float>(),point[1].get<float>(),point[2].get<float>()};
          if(!std::isfinite(Len(p))) throw std::runtime_error("invalid_anchor_world");
          f.anchorWorld[i]=p;
          break;
        }
      }
    }
  }
  f.rootPosition = UnityPosition(root.at("pos"),f.travelRadius);
  f.rootRotation = UnityRotation(root.at("rot"));
  if (local && j.contains("feet") && skel.hasFullBody()) {
    const auto &packet=j.at("feet");
    FootContacts feet;
    for(int i=0;i<2;++i) {
      const auto &p=packet.at(i?"right":"left");
      if(!p.is_array() || p.size()!=3) throw std::runtime_error("invalid_ankle");
      auto &v=feet.ankle[i];
      v={p.at(0).get<float>(),p.at(1).get<float>(),-p.at(2).get<float>()};
      if(!(Len(v)<=1.5f)) throw std::runtime_error("invalid_ankle");
      feet.down[i]=packet.at(i?"rightDown":"leftDown").get<bool>();
    }
    if(feet.down[0] || feet.down[1]) f.feet=feet;
  }
  if(local && skel.hasFullBody() && j.contains("fall")) {
    const auto &a=j.at("fall");
    if(j.contains("feet") || !a.is_object()) throw std::runtime_error("invalid_fall_support");
    const auto number=[](const Json &v,float lo,float hi) {
      if(!v.is_number()) throw std::runtime_error("invalid_fall_support");
      const double n=v.get<double>();
      if(!(lo<=n && n<=hi)) throw std::runtime_error("invalid_fall_support");
      return static_cast<float>(n);
    };
    FallSupport fall;
    fall.hip=number(a.at("hip"),0,1.5f);
    for(const char *key:{"lift","pitch"})
      if(!a.at(key).is_array() || a.at(key).size()!=2) throw std::runtime_error("invalid_fall_support");
    for(int i=0;i<2;++i) {
      fall.lift[i]=number(a.at("lift")[i],0,1.5f);
      fall.pitch[i]=number(a.at("pitch")[i],-2.f,1.5f);
    }
    f.fall=fall;
  }
  for (size_t i = 0; i < skel.expressionCount; ++i) {
    const auto it = expr.find(skel.expressions[i].data());
    if (it == expr.end()) continue;
    float weight = it->get<float>();
    if (!std::isfinite(weight) || weight < 0 || weight > 1)
      throw std::runtime_error("invalid_expression_weight");
    f.expressions[i] = weight;
  }
  return f;
}

struct Timeline : poser::PoseTimeline<Frame> {
  uint64_t session = 0, grant = 0;
  Skeleton skeleton;
  Frame sample(double now) const {
    return sampleAt(now,skeleton.rate,[this](const Frame &a,const Frame &b,float t,double bounded) {
      return blend(a,b,t,bounded);
    });
  }
  Frame blend(const Frame &a,const Frame &b,float t,double bounded) const {
    auto interpolate = [t](Quat start, Quat end) {
      return t <= 1 ? Quat::Slerp(start, end, t)
                    : NormQ(end * Quat::Slerp({}, Conj(start)*end, t-1));
    };
    Frame out = b;
    out.sourceTime = bounded;
    for (size_t i = 0; i < skeleton.size; ++i) {
      if (a.joints[i] && b.joints[i]) out.joints[i] = interpolate(*a.joints[i], *b.joints[i]);
      else if (t < 1) out.joints[i].reset();
    }
    out.rootPosition = a.rootPosition + (b.rootPosition-a.rootPosition)*t;
    if (float n = Len(out.rootPosition); n > out.travelRadius)
      out.rootPosition = out.rootPosition * (out.travelRadius / n);
    out.rootRotation = interpolate(a.rootRotation, b.rootRotation);
    // Interpolate local contact channels without predicting past the last sample.
    if(t<1) {
      out.blushWeight=a.blushWeight+(b.blushWeight-a.blushWeight)*t;
      for(size_t n=0;n<2;++n)
        out.chestOffset[n]=a.chestOffset[n]+(b.chestOffset[n]-a.chestOffset[n])*t;
      const auto &from=a.cheekContact,&to=b.cheekContact;
      auto &contact=out.cheekContact;
      if(from.side==to.side) {
        contact.reach=from.reach+(to.reach-from.reach)*t;
        contact.x=from.x+(to.x-from.x)*t;
        contact.y=from.y+(to.y-from.y)*t;
      } else {
        // Keep each hand's own target on entry and exit. On a direct hand
        // change, fade the old correction to zero before engaging the new one.
        const bool swap=from.side && to.side;
        if(!to.side || (swap && t<.5f)) {
          contact=from;
          contact.reach*=swap ? 1-2*t : 1-t;
        } else contact.reach*=swap ? 2*t-1 : t;
      }
    }
    // Only interpolate an existing pin on the same joint. A new pin or
    // release takes effect exactly at b, and prediction never moves a pin.
    if(bounded<b.sourceTime) {
      for(size_t i=0;i<out.anchorWorld.size();++i) {
        const auto &left=a.anchorWorld[i], &right=b.anchorWorld[i];
        if(left && right) out.anchorWorld[i]=*left+(*right-*left)*t;
        else out.anchorWorld[i]=left;
      }
    }
    // Sample the foot and hips on the same clock. During a step transition
    // only the shared stance foot remains locked between packet times.
    if (a.feet && b.feet) {
      for(int i=0;i<2;++i) {
        out.feet->down[i]=t<=0 ? a.feet->down[i] :
          t<1 ? a.feet->down[i] && b.feet->down[i] : b.feet->down[i];
        out.feet->ankle[i]=a.feet->ankle[i]+(b.feet->ankle[i]-a.feet->ankle[i])*t;
      }
      if(!out.feet->down[0] && !out.feet->down[1]) out.feet.reset();
    } else if(t<1) out.feet.reset();
    // A recovery between two stance frames must never inherit a planted
    // anchor. Hold the last known contact on extrapolation, including lift.
    if(a.fall && b.fall) {
      const float u=mmd::Clamp(t,0.f,1.f);
      const auto mix=[u](float x,float y){return x+(y-x)*u;};
      out.fall->hip=mix(a.fall->hip,b.fall->hip);
      for(int i=0;i<2;++i) {
        out.fall->pitch[i]=mix(a.fall->pitch[i],b.fall->pitch[i]);
        out.fall->lift[i]=mix(a.fall->lift[i],b.fall->lift[i]);
      }
    } else if(t<1 && (a.fall || b.fall)) {
      out.fall=a.fall;
      out.feet=a.feet;
    }
    for (size_t i = 0; i < skeleton.expressionCount; ++i)
      if (a.expressions[i] && b.expressions[i])
        out.expressions[i] = mmd::Clamp(*a.expressions[i]+(*b.expressions[i]-*a.expressions[i])*t, 0.f, 1.f);
    return out;
  }
  bool expired(double grantedAt, double now) const {
    return Timing.expired(lastReceived(grantedAt),now);
  }
};

// Unity wire coordinates face +Z, while the retargeter's source rig faces -Z.
inline Vec3 BodySourcePosition(Vec3 unity) { return {-unity.x,unity.y,-unity.z}; }
inline Quat BodySourceRotation(Quat unity) { return {-unity.x,unity.y,-unity.z,unity.w}; }

inline camera_pose::Frame CameraFrame(const Skeleton &skeleton, const Frame &frame, bool fullBody = false) {
  std::array<Quat, MaxBones> world{};
  std::array<int, MaxBones> sources;
  sources.fill(-1);
  for (size_t i = 0; i < skeleton.size; ++i) {
    const int joint = skeleton.order[i], parent = skeleton.parents[joint], role = skeleton.roles[joint];
    world[joint] = parent < 0 ? Quat{} : world[parent];
    if (role >= 0 && (fullBody || SupportedRole(role)) && frame.joints[joint]) {
      // Switching ownership of the legs must not reverse arm swing.
      world[joint] = NormQ(world[joint] * BodySourceRotation(*frame.joints[joint]));
      sources[role] = joint;
    }
  }
  camera_pose::Frame mapped;
  auto assign = [&](int role, Quat &q, bool &valid) {
    if (int i = sources[role]; i >= 0) {q = world[i]; valid = true;}
  };
  for (int side = 0; side < 2; ++side)
    for (int i = 0; i < camera_pose::kSegments; ++i)
      assign(camera_pose::Role(side,i), mapped.rotation[side][i], mapped.valid[side][i]);
  const int body[] = {7, 8, 9, 11, 12};
  for (size_t i = 0; i < std::size(body); ++i) assign(body[i], mapped.body[i], mapped.bodyValid[i]);
  assign(10, mapped.head, mapped.headValid);
  if (fullBody)
    for (size_t i = 0; i < camera_pose::LowerRoles.size(); ++i)
      if (const int joint = sources[camera_pose::LowerRoles[i]]; joint >= 0) mapped.lower[i] = world[joint];
  return mapped;
}

struct Control {
  uint64_t session = 0, grant = 0, revision = 0;
  std::string actor, model, state = "pending", reason;
  bool grab = false;
};
struct Channel {
  DoubleBuffer<Control> control;
  DoubleBuffer<Timeline> poses;
  grab::Queue grabs;
  std::atomic<uint64_t> grabSession{0};
  std::atomic<uint64_t> connected{0}, accepting{0}, disconnect{0};
  void requestDisconnect(uint64_t session) {
    if (!session || connected.load() != session) return;
    accepting.store(0);
    disconnect.store(session);
  }
};
inline Channel &Bus() { static Channel bus; return bus; }

// One wire-level binding at a time. A batched change still revokes the
// previously announced grant before announcing the next one.
class ControlWire {
  Control bound_;
  grab::Stream stream_;
  static Json Actor(const Control &control) {
    return {{"key",control.actor},{"model",control.model}};
  }
public:
  bool grabbing() const { return bound_.grab && bound_.grant; }
  long waitMicros(double now) const { return grabbing() ? stream_.waitMicros(now) : 25000; }
  template<class Send> bool pump(Channel &bus,double now,Send &send) {
    if (!grabbing() || bus.accepting.load()!=bound_.grant) return true;
    return stream_.pump(bus.grabs,bound_.grant,now,send);
  }
  template<class Send>
  bool revoke(const std::string &reason, Send &&send) {
    if (!bound_.grant) return true;
    if (grabbing() && !stream_.cancel(Now(),send)) return false;
    stream_={};
    const auto actor = Actor(bound_);
    bound_ = {};
    return send(Json{{"v",1},{"type","control"},{"state","revoked"},{"reason",reason}}) &&
           send(Json{{"v",1},{"type","unbind"},{"actor",actor}});
  }
  template<class Send>
  bool update(const Control &control, Send &&send) {
    if (control.state == "revoked") return revoke(control.reason,send);
    if (control.state != "granted" || control.grant == bound_.grant) return true;
    if (!revoke("rebound",send)) return false;
    bound_ = control;
    Json granted{{"v",1},{"type","control"},{"state","granted"},{"reason",control.reason}};
    if (bound_.grab) granted["grab"]=true;
    return send(Json{{"v",1},{"type","bind"},{"actor",Actor(bound_)}}) &&
           send(granted);
  }
};

class Receiver {
  Channel &bus_;
  Timeline timeline_;
  bool hasHello_ = false;
  const bool local_,engine_;
public:
  Receiver(Channel &bus, uint64_t session, bool local=false, bool engine=false)
      : bus_(bus),local_(local),engine_(engine) { timeline_.session = session; }
  ~Receiver() { if (hasHello_) { bus_.grabSession.store(0); bus_.connected.store(0); } }
  Json message(const Json &message, const std::string &pair, double now, bool verifiedHostTime=false) {
    if (!hasHello_) {
      timeline_.skeleton = ReadHello(message, pair);
      const auto caps=message.find("capabilities");
      const bool grab=caps!=message.end() && caps->is_array() &&
          std::find(caps->begin(),caps->end(),"grab")!=caps->end();
      hasHello_ = true;
      bus_.grabSession.store(grab ? timeline_.session : 0);
      bus_.connected.store(timeline_.session);
      Json welcome{{"v",1},{"type","welcome"},{"session","s-"+std::to_string(timeline_.session)},
        {"actor",nullptr},{"accepted_bones",timeline_.skeleton.accepted},{"control","pending"}};
      if (grab) welcome["capabilities"]=Json::array({"grab"});
      return welcome;
    }
    const auto type = message.at("type").get<std::string>();
    if (type == "status") return nullptr;
    const auto grant = bus_.accepting.load();
    if (type != "pose" || !grant || bus_.disconnect.load() == timeline_.session) return nullptr;
    Control view;
    if (!bus_.control.read(view) || view.session != timeline_.session || view.grant != grant ||
        view.state != "granted") return nullptr;
    auto frame = ReadPose(message, timeline_.skeleton, now,local_,engine_);
    if (timeline_.grant != grant) {
      timeline_.grant = grant;
      timeline_.clear();
    }
    if (timeline_.push(std::move(frame),local_ && verifiedHostTime)) bus_.poses.publish(timeline_);
    return nullptr;
  }
  bool paired() const { return hasHello_; }
};
inline float Fade(double begin, double now) {
  return Timing.progress(begin,now);
}
} // namespace interaction
