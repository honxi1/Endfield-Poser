#pragma once
#include "math/mmd_retarget.h"
#include <algorithm>
#include <array>
#include <string>
#include <vector>

// A display-only layer for a local, admitted actor. Input holds bone indices,
// never Unity handles. The service checks the actor revision on each callback.
namespace interaction_detail {
constexpr int MaxSites=96;
enum class Kind { Cheek, Ear, Hair, Tail };
struct Site {
  int index;
  Kind kind;
  int parent; // same-chain bone index, or -1 at the root
  int side;   // anatomical left +1, right -1
};

class Motion {
  struct Segment {
    int child=-1; // segment slot; a Nub provides direction but is never driven
    bool nub=false;
    Vec3 pull{};
    float tap=0;
    bool written=false;
    Vec3 originalPos{},writtenPos{};
    Quat originalRot{},writtenRot{};
  };
  std::vector<Site> sites_;
  std::vector<Segment> motion_;
  std::vector<void*> identity_;
  int selected_=-1;
  Vec3 drag_{};
  double last_=-1,pressed_=-1,refreshed_=-1;
  float weight_=0;

  static bool finite(Vec3 v) {
    return std::isfinite(v.x)&&std::isfinite(v.y)&&std::isfinite(v.z);
  }
  static Vec3 limited(Vec3 v,float limit) {
    const float d=Len(v);
    return !std::isfinite(d)?Vec3{}:(d>limit?v*(limit/d):v);
  }
  static Vec3 direction(const mmd::Matrix &m,Vec3 p) {
    // Transform only the linear part. Subtracting world points here loses
    // submillimetre cheek motion on maps far from the Unity origin.
    return {m.m[0]*p.x+m.m[4]*p.y+m.m[8]*p.z,
            m.m[1]*p.x+m.m[5]*p.y+m.m[9]*p.z,
            m.m[2]*p.x+m.m[6]*p.y+m.m[10]*p.z};
  }
  int slot(int index) const {
    for(int n=0;n<int(sites_.size());++n) if(sites_[n].index==index)return n;
    return -1;
  }
  template<class Bones>
  bool matches(const Bones &bones,int n)const {
    const int i=sites_[n].index;
    return i>=0 && i<int(bones.size()) && bones[i].transform==identity_[n] &&
           bones[i].parentIdx>=0 && bones[i].parentIdx<int(bones.size()) &&
           bones[i].parent==bones[bones[i].parentIdx].transform;
  }
  static bool position(void *t,Vec3 &v) {
    return poser_secondary::Read(g_transform_get_localPosition,t,&v,sizeof(v))&&finite(v);
  }
  static bool rotation(void *t,Quat &q) {
    return poser_secondary::Read(g_transform_get_localRotation,t,&q,sizeof(q))&&
           std::abs(QuatLen(q)-1)<.005f;
  }
  // Keep the chosen strand independent of any other strands on this side.
  float influence(int n)const {
    if(selected_<0 || motion_[n].nub)return 0;
    const auto &a=sites_[selected_],&b=sites_[n];
    if(a.kind!=b.kind)return 0;
    if(a.kind==Kind::Cheek)return a.side!=b.side?0:n==selected_?1.f:.55f;
    // Rotate the link that carries the touched point. Spread a smaller
    // counterweight to the next two links so long tails bend in an arc.
    const int pivot=a.parent<0?selected_:slot(a.parent);
    if(pivot<0)return 0;
    if(n==pivot)return 1;
    if(b.index==sites_[pivot].parent)return .42f;
    if(b.parent==sites_[pivot].index)return .62f;
    if(a.parent>=0 && b.parent==a.index)return .26f;
    return 0;
  }
  template<class Bones,class Allowed>
  void draw(const Bones &bones,const Allowed &allowed) {
    if(!(weight_>0))return;
    for(int n=0;n<int(sites_.size());++n) {
      const auto &s=sites_[n];
      auto &m=motion_[n];
      if(m.nub || (Len(m.pull)<.00002f && m.tap<.003f) ||
         !matches(bones,n) || !allowed(s.index))continue;
      const auto &b=bones[s.index];
      mmd::Matrix parent,inverse;
      if(!MmdReadMatrix(g_transform_get_localToWorldMatrix,b.parent,&parent) ||
         !mmd::Inverse(parent,inverse))continue;
      if(s.kind==Kind::Cheek) {
        // Compose with the latest SMC expression in the parent frame. A
        // gentle inward pressure on down fades as the user starts pulling.
        if(!position(b.transform,m.originalPos))continue;
        const Vec3 inward=Norm(direction(parent,m.originalPos))*(-.003f*m.tap);
        const Vec3 step=limited(m.pull+inward,.018f)*weight_;
        const Vec3 local=direction(inverse,step);
        if(!finite(local) || Len(local)>2.f)continue;
        m.writtenPos=m.originalPos+local;
        m.written=poser_secondary::Position(b.transform,m.writtenPos);
      } else {
        // Rotate around the parent-space hinge, retaining every bone length.
        if(!rotation(b.transform,m.originalRot))continue;
        Vec3 ray;
        if(m.child>=0 && matches(bones,m.child)){
          if(!position(bones[sites_[m.child].index].transform,ray))continue;
          ray=m.originalRot*ray;
        }else if(!position(b.transform,ray))continue;
        if(Len(ray)<.00001f)continue;
        const Vec3 tangent=Norm(ray);
        const Vec3 flick=std::abs(tangent.y)<.85f?Vec3{0,1,0}:Vec3{s.side<0?-1.f:1.f,0,0};
        const float limit=s.kind==Kind::Ear?.30f:s.kind==Kind::Tail?.21f:.16f;
        const Vec3 bend=direction(inverse,m.pull)*Len(direction(parent,tangent))+
                        flick*(m.tap*.035f);
        const Vec3 axis=limited(Cross(tangent,bend),limit);
        if(Len(axis)<.0001f)continue;
        m.writtenRot=NormQ(Quat::AxisAngle(axis,Len(axis)*weight_)*m.originalRot);
        m.written=poser_secondary::Rotation(b.transform,m.writtenRot);
      }
    }
  }
public:
  const std::vector<Site> &sites()const{return sites_;}
  template<class Bones>
  void bind(const Bones &bones) {
    *this=Motion{};
    struct Candidate {Site site;bool nub;};
    std::vector<Candidate> candidates;
    for(int i=0;i<int(bones.size());++i){
      const auto &b=bones[i];
      if(!b.transform || !b.parent || b.parentIdx<0 || b.parentIdx>=int(bones.size()) ||
         b.parent==b.transform || b.parent!=bones[b.parentIdx].transform)continue;
      std::string name(b.name);
      for(auto &c:name)if(c>='A'&&c<='Z')c+=char('a'-'A');
      const auto prefix=[&](const char *p){return name.rfind(p,0)==0;};
      int side=name.find("_l_")!=name.npos?1:name.find("_r_")!=name.npos?-1:0;
      Kind kind;
      if(name=="facelfcheekotjoint" || name=="facelfcheekotdnjoint" ||
         name=="facertcheekotjoint" || name=="facertcheekotdnjoint"){
        kind=Kind::Cheek;side=prefix("facelf")?1:-1;
      }else{
        // Exclude meshes, expression controls, physics components and props.
        if(name.find("_jnt")==name.npos)continue;
        if(prefix("ear_base_"))kind=Kind::Ear;
        else if(prefix("hair_base_") || prefix("hair_side_") || prefix("hair_back_") ||
                prefix("hair_front_"))kind=Kind::Hair;
        else if(prefix("tail_base_"))kind=Kind::Tail;
        else continue;
      }
      candidates.push_back({{i,kind,-1,side},name.find("nub")!=name.npos});
    }
    // Reserve room for small features even on rigs with many strands.
    for(auto kind:{Kind::Cheek,Kind::Ear,Kind::Tail,Kind::Hair}){
      for(auto c:candidates){
        if(c.site.kind!=kind)continue;
        if(sites_.size()>=MaxSites)break;
        const auto &b=bones[c.site.index];
        const int p=slot(b.parentIdx);
        if(p>=0 && !motion_[p].nub && sites_[p].kind==kind && sites_[p].side==c.site.side){
          c.site.parent=b.parentIdx;
          if(motion_[p].child<0)motion_[p].child=int(sites_.size());
        }else if(c.nub)continue;
        sites_.push_back(c.site);
        motion_.push_back({-1,c.nub});
        identity_.push_back(b.transform);
      }
    }
  }
  void touch(int index,Vec3 worldDelta,double now) {
    const int next=slot(index);
    if(next<0 || !std::isfinite(now) || !finite(worldDelta)){cancel();return;}
    if(next!=selected_)pressed_=now;
    selected_=next;refreshed_=now;
    const auto kind=sites_[next].kind;
    drag_=kind==Kind::Cheek?limited(worldDelta*.40f,.018f):
          kind==Kind::Ear?limited(worldDelta*4.f,.30f):
          kind==Kind::Tail?limited(worldDelta*1.7f,.21f):limited(worldDelta*2.8f,.16f);
  }
  void release(){selected_=-1;drag_={};}
  void cancel(){
    release();weight_=0;
    for(auto &m:motion_){m.pull={};m.tap=0;}
  }
  template<class Bones>
  void undo(const Bones &bones) {
    for(int n=0;n<int(sites_.size());++n){
      auto &m=motion_[n];
      if(!m.written)continue;
      m.written=false;
      if(!matches(bones,n))continue;
      auto *t=bones[sites_[n].index].transform;
      // A fresh animation/physics write supersedes our previous base.
      if(sites_[n].kind==Kind::Cheek){
        Vec3 v;
        if(position(t,v) && Len(v-m.writtenPos)<1e-6f)poser_secondary::Position(t,m.originalPos);
      }else{
        Quat q;
        if(rotation(t,q) && Quat::Angle(q,m.writtenRot)<.001f)
          poser_secondary::Rotation(t,m.originalRot);
      }
    }
  }
  template<class Bones,class Allowed>
  void apply(const Bones &bones,double now,float weight,const Allowed &allowed) {
    undo(bones);
    if(!std::isfinite(now) || !std::isfinite(weight) || now<last_){cancel();last_=-1;return;}
    const float dt=last_<0?1.f/60.f:float((std::min)(now-last_,.1));
    last_=now;
    weight_=std::clamp(weight,0.f,1.f);
    if(now-refreshed_>.20)release();
    const float pulse=selected_<0?0.f:float(std::exp(-12.*(std::max)(0.,now-pressed_)));
    for(int n=0;n<int(sites_.size());++n){
      auto &m=motion_[n];
      const float f=influence(n);
      const float rate=f>0?(sites_[n].kind==Kind::Tail?14.f:26.f):12.f;
      const float k=-std::expm1(-dt*rate);
      m.pull=m.pull+(drag_*f-m.pull)*k;
      m.tap+=(pulse*f-m.tap)*k;
    }
    draw(bones,allowed);
  }
  template<class Bones,class Allowed>
  void replay(const Bones &bones,const Allowed &allowed) {
    // SMC and accessory simulation can publish after the body. Recompose on
    // top of that result, without advancing the gesture clock for each camera.
    undo(bones);
    draw(bones,allowed);
  }
  template<class Bones>
  void reset(const Bones &bones,bool same) {
    if(same)undo(bones);
    *this=Motion{};
  }
};
} // namespace interaction_detail
