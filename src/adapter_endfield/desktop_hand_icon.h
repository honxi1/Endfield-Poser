#pragma once
#include <imgui.h>

namespace desktop_hand_icon {
// Palm centre (0,0) remains the exact touch point for either silhouette.
// The back of the left hand has the thumb on the right.
static void Draw(ImDrawList &draw,ImVec2 pos,float scale,bool right,bool closed,bool hover,bool held) {
  const ImU32 ink=right ? IM_COL32(255,175,91,255) : IM_COL32(84,229,249,255);
  const ImU32 shade=IM_COL32(10,24,39,192);
  const bool hot=held || hover;
  const auto point=[&](float x,float y) {
    return ImVec2(pos.x+(right?-x:x)*scale,pos.y+y*scale);
  };
  // Concave fill avoids darker seams between fingers and palm. Mirror
  // both X and winding so the AA fringe always faces outwards.
  const auto shape=[&](const auto &outline) {
    constexpr int count=sizeof(outline)/sizeof(outline[0]);
    ImVec2 pts[count];
    for(int k=0;k<count;++k) {
      const auto &p=outline[right?count-1-k:k];
      pts[k]=point(p.x,p.y);
    }
    draw.AddPolyline(pts,count,shade,4.0f*scale,ImDrawFlags_Closed);
    draw.AddConcavePolyFilled(pts,count,(ink&~IM_COL32_A_MASK) |
      (ImU32(held?159:hover?127:78)<<IM_COL32_A_SHIFT));
    draw.AddPolyline(pts,count,ink,1.65f*scale,ImDrawFlags_Closed);
  };
  if(closed || held) {
    static const ImVec2 fist[]={
      {-9,18},{-10,13},{-15,6},{-16,-6},{-15,-10},{-12,-12},{-9,-12},
      {-7,-10},{-6,-14},{-3,-16},{0,-16},{2,-14},{5,-16},{8,-16},
      {10,-13},{10,-11},{13,-12},{16,-10},{17,-7},{16,-1},{18,2},
      {17,7},{11,14},{10,18},{8,19},{-7,19}};
    shape(fist);
    for(float x : {-7.f,2.f,10.f})
      draw.AddLine(point(x,x==2?-14:-10),point(x-1,-5),shade,1.5f*scale);
    draw.AddLine(point(16,-1),point(10,4),shade,1.5f*scale);
  } else {
    static const ImVec2 palm[]={
      {-9,19},{-10,14},{-15,5},{-16,0},{-21,-15},{-20,-18},{-17,-19},{-15,-17},
      {-10,-6},{-10,-10},{-14,-26},{-13,-29},{-10,-30},{-8,-28},{-4,-11},
      {-4,-33},{-2,-36},{1,-36},{3,-33},{3,-12},{7,-28},{10,-30},{13,-28},
      {13,-25},{10,-5},{10,0},{18,-8},{21,-9},{24,-7},{24,-4},{17,6},
      {11,14},{10,19},{8,20},{-7,20}};
    shape(palm);
  }
  const ImU32 accent=hot ? IM_COL32(255,239,174,255) : ink;
  draw.AddLine(point(-7,14),point(8,14),accent,1.8f*scale);
  if(hot) {
    draw.AddCircle(pos,6.5f*scale,shade,24,3.8f*scale);
    draw.AddCircle(pos,6.5f*scale,accent,24,1.7f*scale);
  }
  draw.AddCircleFilled(pos,3.6f*scale,shade,16);
  draw.AddCircleFilled(pos,2.f*scale,held?IM_COL32_WHITE:accent,16);
}
} // namespace desktop_hand_icon
