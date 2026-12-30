#pragma once
#include "adapter_endfield/interaction_touch.h"
#include "integrations/secondary_bone_profiles.h"
#include <cstring>
#include <vector>

// Actor indices are valid for one rig revision. Never cache Unity handles here.
namespace interaction_rig {
using interaction_touch::Point;
using interaction_touch::Hit;
using interaction::grab::Part;
enum class Region { Finger, Lips, Cheek, Chest, Ear, Hair, Tail, Chin, Eye };
struct Site {
  int index, parent, side;
  Region region;
};
struct Contact {
  Hit hit;
  int bone=-1,cheekSide=0;
  float axisX=0,axisY=0,lateral=0;
};
struct Rig {
  std::vector<Site> sites;
  int right=-1,left=-1,fingers=0;
  template<class Bones,class Roles>
  void bind(const Bones &bones,const Roles &roles,const std::string &model) {
    sites.clear();fingers=0;
    auto find=[&](const char *name) {
      for(int i=0;i<int(bones.size());++i)if(!std::strcmp(bones[i].name,name))return i;
      return -1;
    };
    if(poser_secondary::ResolvePair(model,find,right,left)){
      sites.push_back({right,-1,-1,Region::Chest});
      sites.push_back({left,-1,1,Region::Chest});
    }
    for(int i=0;i<30;++i){
      const int index=roles[24+i];
      if(index<0 || index>=int(bones.size()))continue;
      const int parent=i%3?roles[23+i]:-1;
      sites.push_back({index,parent,i<15?1:-1,Region::Finger});
      ++fingers;
    }
    auto landmark=[&](const char *name,Region region,int side=0){
      const int index=find(name);
      if(index>=0)sites.push_back({index,-1,side,region});
    };
    landmark("lipMupJoint",Region::Lips);
    landmark("lipMdnJoint",Region::Lips);
    landmark("faceMdJawDnJoint",Region::Chin);
    landmark("eyeLfJoint",Region::Eye,1);
    landmark("eyeRtJoint",Region::Eye,-1);
  }
};

inline bool valid(Point p){ return poser::picking::usable(p); }
inline Point closest(Point b,Point a,float x,float y){
  if(!valid(a))return b;
  const float dx=b.x-a.x,dy=b.y-a.y,d2=dx*dx+dy*dy;
  if(d2<1 || d2>.09f*b.ppm*b.ppm)return b;
  const float t=std::clamp(((x-a.x)*dx+(y-a.y)*dy)/d2,0.f,1.f);
  return {a.x+dx*t,a.y+dy*t,a.ppm+t*(b.ppm-a.ppm),a.depth+t*(b.depth-a.depth),true};
}

// Face markers move with the head, including when it tilts relative to the
// torso. Use both lips to locate the mouth and the lower jaw to separate
// two small adjacent targets even when their pixel margins overlap.
struct Face {
  Point mouth{},jaw{},eyes[2]{};
  float downX=0,downY=1,size=1,width=1,gap=0;
  bool back=false;
  static Point middle(Point a,Point b){
    if(!valid(a))return b;
    if(!valid(b))return a;
    return {(a.x+b.x)*.5f,(a.y+b.y)*.5f,(a.ppm+b.ppm)*.5f,(a.depth+b.depth)*.5f,true};
  }
  template<class Get>
  Face(const Rig &rig,Point head,Get get){
    for(const auto &s:rig.sites){
      if(s.region==Region::Eye)eyes[s.side>0]=get(s.index);
      if(s.region==Region::Lips)mouth=middle(mouth,get(s.index));
      if(s.region==Region::Chin)jaw=get(s.index);
    }
    const bool pair=valid(eyes[0]) && valid(eyes[1]);
    const auto center=pair?middle(eyes[0],eyes[1]):Point{};
    if(pair){
      const float span=std::hypot(eyes[0].x-eyes[1].x,eyes[0].y-eyes[1].y)/center.ppm;
      const float length=std::hypot(span,eyes[0].depth-eyes[1].depth);
      if(length>.025f && length<.14f){
        size=std::clamp(length/.067f,.82f,1.25f);
        width=std::clamp(span/length,.66f,1.f);
      }
    }
    if(!valid(mouth))return;
    back=valid(head) && mouth.depth>head.depth+.026f;
    auto aim=[&](Point from,Point to){
      if(!valid(from) || !valid(to))return false;
      const float dx=to.x-from.x,dy=to.y-from.y,n=std::hypot(dx,dy);
      if(n<.009f*mouth.ppm || n>.17f*mouth.ppm)return false;
      downX=dx/n;downY=dy/n;return true;
    };
    if(!aim(center,mouth))aim(mouth,jaw);
    if(valid(jaw))gap=(jaw.x-mouth.x)*downX+(jaw.y-mouth.y)*downY;
    if(gap<.008f*mouth.ppm || gap>.10f*mouth.ppm)gap=0;
  }
  float score(Region region,Point p,float x,float y,bool touchOnly)const{
    if(region==Region::Lips)p=mouth;
    const float u=(x-p.x)*downY-(y-p.y)*downX,v=(x-p.x)*downX+(y-p.y)*downY;
    const float below=(x-mouth.x)*downX+(y-mouth.y)*downY;
    const float scale=p.ppm*size,margin=touchOnly?.006f:0.f;
    const float floor=touchOnly?5.f:3.5f;
    float rx=.045f,ry=.041f;
    if(region==Region::Lips){
      if(gap>0 && below>.48f*gap)return 2;
      rx=.032f*width;ry=.018f;
    }else if(region==Region::Chin){
      if(gap>0 && below<=.48f*gap)return 2;
      rx=.04f*width;ry=.028f;
    }
    return std::hypot(u/(std::max)(floor,(rx+margin)*scale),
                      v/(std::max)(floor,(ry+margin)*scale));
  }
};

// Refine the ordinary body hit. An obscuring hand wins over a cheek or
// accessory. Extra chains are for touch only, never physical drag handles.
inline Contact refine(const Rig &rig,const std::vector<Point> &projected,
    const Point (&body)[interaction_touch::Count],Hit original,float x,float y,bool touchOnly,unsigned fixed){
  Contact out{original};
  auto get=[&](int i){return i>=0 && i<int(projected.size())?projected[i]:Point{};};
  if(original.index>=0 && (fixed&(1u<<original.index)))return out;
  const int head=int(Part::Head);
  const Face face(rig,body[head],get);
  if(face.back && original.index==head)out.hit.zone="hair";
  // The coarse head sphere extends well beyond the lips. Resolve a palm
  // crossing that sphere against the actual mouth depth before face scoring.
  if(original.index==head && valid(face.mouth) && !face.back){
    for(const auto hand:{int(Part::LeftHand),int(Part::RightHand)}){
      const auto p=body[hand];
      if(!valid(p) || (fixed&(1u<<hand)) || p.depth>=face.mouth.depth-.005f ||
         std::hypot(x-p.x,y-p.y)>.048f*p.ppm)continue;
      if(out.hit.index==head || p.depth-.04f<out.hit.surface)
        out.hit={hand,"palm",p.depth-.04f};
    }
    original=out.hit;
  }
  float best=1.01f;
  for(auto &s:rig.sites){
    Point p=get(s.index);
    if(!valid(p))continue;
    p=closest(p,get(s.parent),x,y);
    int host=int(Part::Head);
    const char *zone="";
    float radius=0;
    bool local=false;
    switch(s.region){
      case Region::Eye: continue;
      case Region::Finger: zone="fingers";host=int(s.side>0?Part::LeftHand:Part::RightHand);radius=.023f;break;
      case Region::Cheek: zone="cheek";radius=.039f;local=true;break;
      case Region::Lips: zone="lips";radius=.022f;break;
      case Region::Chin: zone="chin";radius=.028f;break;
      case Region::Chest: zone="chest";host=int(Part::Chest);radius=.088f;break;
      case Region::Ear: zone="ear";radius=.035f;local=true;break;
      case Region::Hair: zone="hair";radius=.032f;local=true;break;
      case Region::Tail: zone="tail";host=int(Part::Hips);radius=.047f;local=true;break;
    }
    if(!valid(body[host]) || (fixed&(1u<<host)))continue;
    const bool strand=s.region==Region::Hair || s.region==Region::Ear || s.region==Region::Tail;
    const bool facial=host==head && !strand;
    if(facial && face.back)continue;
    if(!touchOnly && strand)continue;
    // Reject the far side of the head. The rear hair remains selectable.
    if(host==int(Part::Head) && p.depth>body[host].depth+.045f &&
       (!strand || std::hypot(x-body[host].x,y-body[host].y)<.135f*body[host].ppm))continue;
    if(original.index!=host && p.depth-radius>original.surface+.012f)continue;
    const float d=facial?face.score(s.region,p,x,y,touchOnly):
      std::hypot(x-p.x,y-p.y)/(std::max)(4.f,p.ppm*(radius+(touchOnly?.006f:0)));
    if(!(d<=1))continue;
    // At the hairline, prioritize facial landmarks over equally near hair.
    const float priority=s.region==Region::Lips?.44f:s.region==Region::Chin?.56f:strand?1.f:.88f;
    const bool behindFace=s.region==Region::Hair && valid(face.mouth) && !face.back &&
                          p.depth>face.mouth.depth-.02f;
    const float score=d*priority+(behindFace?.45f:s.region==Region::Hair?.09f:0.f);
    if(score>=best)continue;
    best=score;
    out.hit={host,zone,p.depth-radius};
    out.bone=local?s.index:-1;
    out.cheekSide=s.region==Region::Cheek?s.side:0;
  }
  if(out.hit.index==int(Part::Chest) && !std::strcmp(out.hit.zone,"chest")){
    const auto r=get(rig.right),l=get(rig.left);
    if(valid(l) && valid(r)){
      const float span=std::hypot(l.x-r.x,l.y-r.y);
      if(span>.032f*l.ppm && span<.45f*l.ppm){
        out.axisX=(l.x-r.x)/span;out.axisY=(l.y-r.y)/span;
        out.lateral=std::clamp(((2*x-r.x-l.x)*out.axisX+(2*y-r.y-l.y)*out.axisY)/span,-1.f,1.f);
      }
    }
  }
  return out;
}
} // namespace interaction_rig
