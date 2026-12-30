#pragma once

// Keep the single player's rig view alive while the editor looks at another
// actor. Swap only under g_poseMutex, on a normal game callback; native handles
// are retained by MmdSession. No Unity object is copied or rebound here.
#include "game/actor_context.h"
#include <memory>
#include <utility>
struct MmdEditorContext : ActorContext {
  std::shared_ptr<SMCActorState> face=s_editorSMCPtr;
  MmdEditorContext() : ActorContext(g_actorContext) {}
  void swap() {std::swap(static_cast<ActorContext &>(*this),g_actorContext);}
};
// Reselecting an idle actor rebuilds the editor rig. Leave the face cache
// intact, but never swap an old rig revision over a new interaction grant.
template<class Player> static bool MmdResumeIdleEditor(Player &player) {
  if (player.session.active || !player.context || player.context->animator!=g_charAnimator)
    return false;
  player.context.reset();
  player.contextReferences.reset();
  return true;
}
#ifndef POSER_ACTOR_MMD
static std::shared_ptr<MmdEditorContext> s_mmdEditorContext;
#endif
static thread_local unsigned s_mmdPlaybackDepth=0;
struct MmdPlaybackScope {
  std::shared_ptr<MmdEditorContext> context=s_mmdEditorContext;
  bool swapped=false;
  SMCActorScope face{context?context->face.get():SMCActiveState()};
  MmdPlaybackScope() {
    if(s_mmdPlaybackDepth++==0&&context&&(context->animator!=g_charAnimator||context->revision!=s_bonesRev)) {context->swap();swapped=true;}
  }
  ~MmdPlaybackScope(){if(swapped)context->swap();--s_mmdPlaybackDepth;}
  void syncStoppedOwner() {
    // Returning to the same dancer rebuilds the editor caches with a new
    // revision. Stop must also update that restored editor view's freeze flags.
    if(context&&context->animator==g_charAnimator) {
      context->frozen=g_frozen;context->accessoriesFrozen=g_freezeAccessories;
      context->animatorEnabled=g_animatorWasEnabled;
    }
  }
};
