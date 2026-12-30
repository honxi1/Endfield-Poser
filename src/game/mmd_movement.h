#pragma once
#include "game/actor_movement_lease.h"
#include "game/frozen_grip.h"
#include <array>
#include <memory>
#include <stdexcept>

// These are managed gameplay components, not Unity Behaviours. Resolve their
// own APIs and invoke with an exception output; no fixed offsets or root warps.
static bool MmdMovementInvoke(void *method,void *object,void **args,void **result) {
  __try {
    if(!method||!object||RuntimeClosing()||!il2cpp_runtime_invoke)return false;
    void *exception=nullptr;
    void *value=il2cpp_runtime_invoke(method,object,args,&exception);
    if(result)*result=value;
    return !exception;
  } __except(1){return false;}
}
static bool MmdMovementBool(void *method,void *object,bool *value) {
  void *boxed=nullptr;
  if(!MmdMovementInvoke(method,object,nullptr,&boxed)||!boxed)return false;
  __try {*value=*(unsigned char *)((char *)boxed+16)!=0;return true;}
  __except(1){return false;}
}
static bool MmdMovementUid(void *method,void *object,uint32_t *value) {
  void *boxed=nullptr;
  if(!MmdMovementInvoke(method,object,nullptr,&boxed)||!boxed)return false;
  __try {*value=*(uint32_t *)((char *)boxed+16);return true;}
  __except(1){return false;}
}
static void *MmdMovementMethod(void *klass,const char *name,int count,const char *result,const char *argument=nullptr) {
  void *method=FindMethodInHierarchy(klass,name,count);
  if(!method||!MetadataClassIs(il2cpp_method_get_return_type(method),"System",result)||
     (il2cpp_method_get_flags(method,nullptr)&0x10))return nullptr;
  if(argument&&!MetadataClassIs(il2cpp_method_get_param(method,0),"System",argument))return nullptr;
  return method;
}
struct MmdMovementBackend {
  struct Control {void *object=nullptr,*entityGetter=nullptr,*getter=nullptr,*setter=nullptr;};
  void *entity=nullptr,*uidGetter=nullptr,*releasedGetter=nullptr;
  uint32_t uid=0;
  std::array<Control,3> controls{};
  std::shared_ptr<GripReferences> references=std::make_shared<GripReferences>();
  bool retain(void *object) {
    if(!object||!il2cpp_gchandle_new||!il2cpp_gchandle_free)return false;
    const auto handle=il2cpp_gchandle_new(object,false);
    if(!handle)return false;
    references->handles.push_back(handle);return true;
  }
  bool initialize(void *owner) {
    if(!owner||!retain(owner))return false;
    entity=owner;void *klass=il2cpp_object_get_class(entity);
    uidGetter=MmdMovementMethod(klass,"get_instanceUid",0,"UInt32");
    releasedGetter=MmdMovementMethod(klass,"get_markReleased",0,"Boolean");
    if(!uidGetter||!releasedGetter||!MmdMovementUid(uidGetter,entity,&uid))return false;
    const char *members[]={"get_movementComponent","get_charAICom","get_navCom"};
    const char *names[]={"MovementComponent","CharacterAIComponent","NavigationComponent"};
    const char *spaces[]={"Beyond.Gameplay.Core","Beyond.Gameplay.AI","Beyond.Gameplay.Core"};
    for(size_t i=0;i<controls.size();++i) {
      auto &control=controls[i];
      control.entityGetter=FindMethodInHierarchy(klass,members[i],0);
      if(!control.entityGetter||!MetadataClassIs(il2cpp_method_get_return_type(control.entityGetter),spaces[i],names[i]))return false;
      if(!MmdMovementInvoke(control.entityGetter,entity,nullptr,&control.object))return false;
      if(!control.object)continue;
      if(!retain(control.object))return false;
      void *type=il2cpp_object_get_class(control.object);
      control.getter=MmdMovementMethod(type,i==2?"get_lockMove":"get_enabled",0,"Boolean");
      control.setter=MmdMovementMethod(type,i==2?"LockMove":"set_enabled",1,"Void","Boolean");
      if(!control.getter||!control.setter)return false;
    }
    return present(0)&&valid();
  }
  bool valid() {
    if(RuntimeClosing()||!entity)return false;
    uint32_t current=0;bool released=true;
    if(!MmdMovementUid(uidGetter,entity,&current)||current!=uid||
       !MmdMovementBool(releasedGetter,entity,&released)||released)return false;
    for(const auto &control:controls) {
      void *object=nullptr;
      if(!MmdMovementInvoke(control.entityGetter,entity,nullptr,&object)||object!=control.object)return false;
    }
    return true;
  }
  bool present(size_t i)const{return controls[i].object!=nullptr;}
  bool desired(size_t i)const{return i==2;}
  bool read(size_t i,bool &value){return MmdMovementBool(controls[i].getter,controls[i].object,&value);}
  bool write(size_t i,bool value) {
    void *args[]={&value};
    if(!MmdMovementInvoke(controls[i].setter,controls[i].object,args,nullptr))return false;
    bool actual=!value;return read(i,actual)&&actual==value;
  }
};
using MmdMovementLease=poser::ActorMovementLease<MmdMovementBackend>;
// New gameplay movement / AI / navigation acquisition is disabled.
// Retain restoration support for existing session cleanup.
static void MmdResumeMovement(std::shared_ptr<MmdMovementLease> &lease) {
  if(!lease)return;
  const bool restored=lease->release();
  Log("[MMD-MOVE] released entity=%p uid=%u restoreOk=%d",lease->backend.entity,lease->backend.uid,int(restored));
  lease.reset();
}
