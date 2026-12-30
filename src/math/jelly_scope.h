#pragma once
#include <string_view>
namespace poser_jelly_scope {
inline bool VisualComponent(std::string_view name){return name=="HGCharacterHelper";}
inline bool Character(std::string_view model,std::string_view parent,std::string_view entity,bool component) {
  if(!component||parent!="mesh"||model.substr(0,4)!="chr_")return false;
  const auto end=model.find("_postmodel(Clone)");
  if(end==std::string_view::npos||end<=4)return false;
  const auto identity=model.substr(0,end);
  if(entity.empty()||entity[0]!='#')return false;
  size_t i=1;while(i<entity.size()&&entity[i]>='0'&&entity[i]<='9')++i;
  return i>1&&i<entity.size()&&entity[i]=='_'&&entity.substr(i+1)==identity;
}
}
