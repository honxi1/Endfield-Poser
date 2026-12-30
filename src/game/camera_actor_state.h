#pragma once

// Actor data and explicit stream ownership. Caller holds g_poseMutex.
// The selected editor is independent of the active and requested camera target.
namespace external_hands {
struct State {
  camera_pose::Mapper mapper;
  camera_pose::Inbox inbox;
  bool switchOn=false,enabled=false,headEnabled=true,releasing=false;
  bool calibrated[2]={false,false};
  float smooth=.35f;
  std::string status=u8"未启用",error;
  uint64_t applied=0,frames=0,appliedSeq=0;
  void *actor=nullptr;
  int revision=-1;
  uint64_t calibrationSerial=0;
  std::vector<void*> bones;
  std::vector<Quat> start,previous;
  std::vector<bool> owned;
  double tickAt=-1,retryAt=0,logAt=0;
  bool resetPending=false,previewPending=false;
  float immediateError=0,nextFrameError=0;

  std::string label=u8"所选角色";
  void *identity=nullptr;
  std::string generationKey;
  std::shared_ptr<MmdEditorContext> rig;
  std::shared_ptr<GripReferences> references,rigReferences;
  camera_expression::State face;
};
static std::map<void*,std::shared_ptr<State>> s_states;
static std::shared_ptr<State> s_target,s_requested;
static thread_local State *s_override=nullptr;
static void *s_editorIdentity=nullptr;
static State &ForActor(void *actor) {
  auto &state=s_states[actor];
#ifdef POSER_ACTOR_MMD
  const auto &player=MmdPlayerForActor(actor);
  const std::string generation=player.actor==actor?player.actorKey:g_actorRegistry.key(actor,"");
  if(state&&state->generationKey!=generation)state.reset();
#endif
  if(!state){state=std::make_shared<State>();state->identity=actor;
#ifdef POSER_ACTOR_MMD
    state->generationKey=generation;
#endif
  }
  return *state;
}
static State &Current(){return s_override?*s_override:ForActor(g_charAnimator);}
static State *DesiredTarget(){return s_requested&&s_requested->switchOn?s_requested.get():s_target&&s_target->switchOn?s_target.get():nullptr;}
struct StateScope {
  State *previous=s_override;
  camera_expression::Scope face;
  explicit StateScope(State &state):face(state.face){s_override=&state;}
  ~StateScope(){s_override=previous;}
};
struct RigScope {
  std::shared_ptr<MmdEditorContext> rig;
  bool swapped=false;
#ifdef POSER_ACTOR_MMD
  MmdPlayerScope player;
#endif
  SMCActorScope face;
  explicit RigScope(State &state):rig(state.rig),
#ifdef POSER_ACTOR_MMD
    player(MmdPlayerForActor(state.identity)),
#endif
    face(rig?rig->face.get():SMCActiveState()) {
    if(rig&&(rig->animator!=g_charAnimator||rig->revision!=s_bonesRev)){rig->swap();swapped=true;}
  }
  ~RigScope(){if(swapped)rig->swap();}
  bool matches(const State &state)const{return state.identity==g_charAnimator;}
};
static void SetEnabled(bool on) {
  auto &state=Current();if(!state.identity)return;
  if(on==state.switchOn)return;
  if(on&&MmdOwnsCurrentActor()){state.error=u8"此角色正在播放 MMD，请先停止此角色动作";return;}
  if(on) {
    for(auto &item:s_states)if(item.second.get()!=&state) {
      item.second->switchOn=false;item.second->inbox.end();item.second->releasing=item.second->actor!=nullptr;
    }
    state.switchOn=true;state.inbox.clear();state.error.clear();state.retryAt=0;
    state.status=u8"已指定为摄像头目标，冻结此角色后自动使用 MMD 标定";
    s_requested=s_states.at(state.identity);
  } else {
    state.switchOn=false;state.inbox.end();state.releasing=state.actor!=nullptr;
    state.status=u8"正在恢复此角色起始姿态";
    if(s_requested.get()==&state)s_requested.reset();
  }
}
} // namespace external_hands
