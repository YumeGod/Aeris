// Both the inbox and forms refract the actual pane rendered in the previous pass.
uniform sampler2D below;
// The live region may cover only part of the preallocated texture. Clamp
// the upper edge to the last texel centre so refraction never reads stale pixels.
uniform vec4 readRegion;
uniform float dpr, plain, power, photoMix;
uniform vec2 gaze, skyCrop;
const float actionLevel = 1.12;
float fieldLevel(float focus) { return .26 + .36 * focus; }
vec3 reflectedSky(vec2 env);

vec2 unit(vec2 z){return z/max(length(z),.0001);}
float line(float x,float w){return exp(-x*x/(w*w));}
float fog(vec2 a){return exp(-dot(a,a));}
vec3 sdf(vec2 p,vec4 box,float radius){
 vec2 rel=p-box.xy;
 float r=min(radius,min(box.z,box.w));
 vec2 k=abs(rel)-box.zw+r;
 vec2 n=max(k,0.);
 float d=length(n)+min(max(k.x,k.y),0.)-r;
 if(n.x+n.y<.0001)n=k.x>k.y?vec2(1.,0.):vec2(0.,1.);
 return vec3(unit(n)*sign(rel),d);
}
vec3 grab(vec2 x){
 vec2 st=x/size;
 return texture2D(below,min(vec2(st.x,1.-st.y)*readRegion.xy,readRegion.zw)).rgb;
}

// Rounded low lenses. Refraction and the moving reflection are evaluated
// separately so crossing a bright fold does not bleach the entire button.
vec3 lensSurface(vec2 p,vec3 under,vec3 field,vec2 local,float level){
 float d=-field.z;
 if(d< -12.)return under;
 vec3 flux=surfaceWave(p,1.);
 d+=.86*flux.z;
 vec2 n=field.xy;
 vec2 tangent=vec2(-n.y,n.x);
 vec2 delta=p-pointer;
 float hot=presence*fog(delta/vec2(118.,79.));
 float facing=dot(n,unit(vec2(-.54,-.79)+.44*gaze));
 float faceAlpha=smoothstep(-.6,.6,d);
 vec3 behind=under;
 if(faceAlpha<1.){
   float depth=level*(.64+.36*hot);
   float falloff=line(d+1.9-1.4*facing,4.+2.*depth);
   float contact=line(d+.55,.96);
   float shadow=.046*falloff+.069*contact+.036*line(d+2.7,7.)*depth;
   shadow*=smoothstep(-12.,-8.,-field.z);
   behind=under*(1.-shadow*(.79-.43*facing)*vec3(.98,.81,.57)*(1.+.57*night));
   if(d<-.8)return behind;
 }
 float motion=smoothstep(.012,.66,length(slip));
 vec2 direction=unit(slip);
 float along=dot(delta,direction);
 float across=dot(delta,vec2(-direction.y,direction.x));
 // Light gathers ahead of the moving pointer. The displaced image trails
 // behind and folds back through the same thin edge as the lens settles.
 float ridge=along+.009*across*across;
 float wake=motion*line(across,36.)*hot;
 float bulge=wake*(line(ridge-9.,19.)-.68*line(ridge+26.,24.));
 float pressure=hot*dot(slip,n);
 float trail=hot*dot(slip,tangent);
 float rim=max(0.,d);
 float angle=2.39*local.x+1.68*local.y+.73*n.x-1.71*n.y-1.5*gaze.x+gaze.y;
 float corner=abs(n.x*n.y)*2.;
 float lip=4.9+1.4*level+pressure+.55*corner+.65*flux.z;
 float slope=1.-smoothstep(0.,lip,rim);
 vec2 ray=vec2(0.);
 if(slope>0.){
   float wave=impact==0.?0.:impact*line(length(p-waveCenter)-travel,24.);
   float reach=slope*(22.+13.*level+4.*facing+8.*pressure+5.*wave+13.*bulge);
   ray=n*reach+tangent*(11.*trail+1.6*sin(angle))*slope;
 }
 // The image turns over at the shoulder, like the view through a drop.
 vec2 q=p-power*ray-local*vec2(5.4,2.35)*level+2.8*gaze;
 q+=tilt*(5.+16.*slope);
 vec2 flowRay=direction*(13.*bulge-4.*wake)+.82*flux.xy;
 q-=power*flowRay;
 vec3 c=grab(q);
 if(slope>.003){
   float shoulder=line(rim-lip*.52,lip*.25);
   vec3 outside=grab(p+ray*1.72);
   c=mix(c,outside,.57*shoulder);
   vec2 shift=n*shoulder*(.72+.83*level+.66*wake);
   c.rb=mix(c.rb,vec2(grab(q-shift).r,grab(q+shift).b),.58);
 }
 vec3 transmitted=under+c-grab(p);
 vec3 glint=mix(vec3(.99,1.,1.),vec3(.42,.69,1.),night);
 // Gradual brightening at the suspended end, darkening inside the caustic.
 float inner=level*(.077+.092*(1.-local.y)+.065*hot*glintGain)*(1.-.9*slope);
 c=mix(transmitted,glint,inner*(1.-.5*night));
 c=skylight(c,p,local,n,slope,gaze*1.8,1.,.67*flux.z);
 // A curved lens captures a wider angle of the sky than the pane beneath
 // it. The reflection travels against the light passing through the glass.
 vec2 skyUV=(p+.7*flowRay)/size;
 vec2 reflected=.5+.63*(skyUV-.5)*skyCrop+vec2(.21,.31)*local-.18*slip*hot;
 reflected+=.14*bulge*direction+.1*n*slope-.16*tilt;
 vec3 scene=reflectedSky(reflected);
 vec3 ambient=mix(vec3(.64,.71,.80),vec3(.13,.17,.29),night);
 hot*=glintGain;
 wake*=glintGain;
 float sheen=(.11+.16*hot)*smoothstep(0.,3.,rim)*(1.-max(plain,photoMix));
 c+=clamp(scene-ambient,-.18,.18)*sheen;
 if(wake>.001){
   float bend=.13+.30*line(ridge+10.,21.);
   c=mix(c,scene,bend*wake);
   float crest=line(ridge-8.,7.5)+.33*line(ridge-15.,17.);
   float trough=line(ridge+12.,11.);
   c*=1.-vec3(.089,.062,.036)*trough*wake;
   c+=vec3(.83,.94,1.)*crest*wake*(.105-.04*night);
 }
 if(rim<lip*1.6){
   float band=.5+.5*cos(angle*2.17+.86*trail);
   float spec=pow(band,3.);
   vec2 env=.5+.28*local+.4*n*(1.95*slope-.8)+gaze*.19;
   env+=.38*trail*tangent+.27*n*bulge-.19*tilt;
   vec3 sky=reflectedSky(env);
   float rimTone=(.24+.41*spec+.27*corner)*line(d-lip*.38,lip*.37);
   c=mix(c,sky,rimTone);
   float dip=line(d-1.64-.3*pressure,1.02)*(.22+.54*band+.24*hot);
   c*=1.-dip*vec3(.133,.1,.063)*(1.-.56*night);
   float sweep=.15+.29*abs(facing)+.51*spec+.3*corner+.35*hot;
   // Separate the width of the refraction from the outer glint.
   // A moving crescent can brighten without drawing a heavy white outline.
   float sparkle=line(d-.55,max(.455,.515/dpr))*sweep*(.78+.22*spec);
   sparkle+=line(d-lip*(.62+.11*band),.71+.39*corner)*(.18+.36*spec+.32*hot)*(.5+.5*corner);
   sparkle+=line(d-2.72,1.9)*max(0.,facing)*(.1+.22*hot);
   c=mix(c,vec3(1.),clamp(sparkle*(.87+.14*level)*(1.-.48*night),0.,1.));
   float tangentPos=dot(delta,tangent);
   float run=line(tangentPos-11.*trail,14.)-.44*line(tangentPos+21.*trail,19.);
   c+=vec3(.32,.40,.44)*motion*hot*run*line(d-.62,.57)*(1.-.46*night);
 }
 return mix(behind,c,faceAlpha);
}
vec3 buttonLens(vec2 p,vec3 under,vec4 box,float radius,float level,float alpha){
 if(alpha<.002||box.z<1.||box.w<1.||any(greaterThan(abs(p-box.xy),box.zw+vec2(13.))))return under;
 vec3 field=sdf(p,box,radius);
 vec2 diff=p-pointer;
 float proximity=presence*fog(diff/vec2(89.,51.));
 // The glass flexes independently of the DOM labels and hit targets.
 float tension=dot(field.xy,slip)*line(dot(diff,vec2(-field.y,field.x)),39.);
 field.z-=proximity*(.68*level*smoothstep(.02,.38,length(slip))+(.95+1.4*level)*tension);
 vec3 lens=lensSurface(p,under,field,(p-box.xy)/box.zw,level);
 return mix(under,lens,alpha);
}

// A narrow, elastic neck between the stationary lens and the moving one.
// Used where the navigation rail has both a persistent and a moving lens.
vec3 joinedLens(vec2 p,vec3 a,vec3 b,vec4 chosen,vec4 glide,float horizontal,float reach,float pull){
   vec2 axis=vec2(horizontal,1.-horizontal);
   vec2 tangent=axis.yx;
   vec2 center=.5*(chosen.xy+glide.xy);
   float halfWidth=dot(min(chosen.zw,glide.zw),tangent);
   // Broad panes touch in a small arc under the pointer. The shoulders
   // stay apart, and the contact narrows as the tips stretch out.
   float broad=smoothstep(105.,300.,halfWidth);
   float travel=max(0.,halfWidth-48.-28.*broad);
   float touch=clamp(dot(pointer-center,tangent),-travel,travel);
   float side=dot(p-center,tangent)-touch*presence*smoothstep(90.,180.,halfWidth);
   float span=clamp(.46*halfWidth,11.,32.+29.*broad)*(1.-.52*smoothstep(1.,10.,pull));
   float waist=line(side,span);
   float slope=2.*side/(span*span);
   // The two caps pull towards each other, then keep receding after the
   // neck breaks. Include the derivative of the pull in both normals.
   // Leave air between the shoulders even for adjacent, gapless tags.
   float shoulder=1.4*smoothstep(10.,22.,reach);
   float tip=(pull+shoulder)*waist;
   vec2 facing=axis*sign(dot(glide.xy-chosen.xy,axis));
   float pa=max(0.,dot(facing,a.xy)),pb=max(0.,-dot(facing,b.xy));
   a.z-=pa*(tip-shoulder);
   b.z-=pb*(tip-shoulder);
   a.xy=unit(a.xy+pa*tip*slope*tangent);
   b.xy=unit(b.xy+pb*tip*slope*tangent);
   float overlap=dot(chosen.zw+glide.zw-abs(glide.xy-chosen.xy),axis);
   float softEdge=smoothstep(2.,20.,overlap)*smoothstep(40.,120.,halfWidth)
     *smoothstep(0.,14.,abs(dot(glide.xy-chosen.xy,axis)));
   float join=reach*waist+10.*softEdge;
   float h=clamp(.5+.5*(a.z-b.z)/(.05+join),0.,1.);
   float neck=join*h*(1.-h);
   return vec3(unit(mix(a.xy,b.xy,h)+tangent*(reach*waist*h*(1.-h)*slope)),mix(a.z,b.z,h)-neck);
}

// Bend an entire facing rim before joining the two signed distances. The
// shallow, broad shoulder and the narrower advancing crest deform together.
// Span, crest and pressure carry (value, horizontal derivative) so the
// refraction and highlights bend with the wave as it crosses the seam.
vec3 wetRim(vec2 p,vec4 box,float radius,float side,vec4 flow,
            vec2 span,float wet,vec2 crest,float shear,vec2 pressure){
  float dx=p.x-flow.x+side*shear;
  float broad=line(dx,span.x*1.76);
  float inner=line(dx,span.x);
  float slope=-2.*dx/(span.x*span.x)*(1.-dx*span.y/span.x);
  vec2 high=(crest*.65+side*pressure)*inner;
  vec2 low=crest*.35*broad;
  float bend=high.x+low.x-(2.8+1.3*flow.w)*wet;
  float rise=slope*(high.x+low.x/3.0976)+high.y+low.y;
  float h=clamp((side*(p.y-box.y)/box.w+.48)/1.22,0.,1.);
  float amount=h*h*(3.-2.*h);
  float dy=6.*h*(1.-h)/(1.22*box.w);
  vec2 q=p-vec2(0.,side*bend*amount);
  vec3 rim=sdf(q,box,radius+wet*min(10.,box.w*.32));
  vec2 n=rim.xy-vec2(side*rise*amount,bend*dy)*rim.y;
  return vec3(unit(n),rim.z/max(.65,length(n)));
}

// For a wide pair the shared boundary has a variable radius. The two
// contact points trail one another on diagonal strokes, then flow together.
vec3 wetPair(vec2 p,vec4 a,vec4 b,vec4 shape,float pull,vec4 flow,vec2 phase,out vec2 distances,out float pool){
  float gap=abs(a.y-b.y)-a.w-b.w;
  float side=sign(b.y-a.y);
  float halfWidth=min(a.z,b.z);
  float wet=smoothstep(0.,9.,shape.w+1.65*pull);
  // Narrow as the rims use up their remaining reach. This gives shallow
  // fields and tall rows the same gradual pinch despite different gaps.
  float strain=smoothstep(.31,1.,.5*gap/max(.1,pull+.365*shape.w));
  float width=clamp(.43*halfWidth,52.,194.);
  float span=width*(1.-.69*strain+.19*flow.w);
  // Sample one continuous travelling wave across both facing edges. The
  // trailing side is shallower on arrival, then stays fuller on release.
  float dx=p.x-flow.x;
  float t=clamp(.5+.62*dx/span,0.,1.);
  vec2 across=vec2(t*t*(3.-2.*t),3.72*t*(1.-t)/span);
  vec2 lag=wet*(vec2(phase.x,0.)+(phase.y-phase.x)*across);
  vec2 swell=max(lag.x,0.)*vec2(lag.x,2.*lag.y);
  vec2 spread=vec2(span,0.)+.42*span*lag+.27*width*strain*swell;
  vec2 crest=vec2(pull+.115*shape.w+wet*(2.8+3.*flow.w),0.)+4.6*lag;
  vec2 pressure=flow.z*wet*(vec2(5.4,0.)+8.*flow.y*(across-vec2(.5,0.)));
  // On an upward stroke it is the lower rim that trails the pointer.
  float shear=flow.y*min(48.,span*.42)*(.22+1.55*flow.z);
  vec3 upper=wetRim(p,a,shape.x,side,flow,spread,wet,crest,shear,pressure);
  vec3 lower=wetRim(p,b,shape.y,-side,flow,spread,wet,crest,shear,pressure);
  distances=vec2(upper.z,lower.z);
  float blend=shape.w*line(dx,spread.x*1.24);
  // The air on each side ends in a rounded cap. A plain smooth minimum
  // here would leave needle points where the two long rims are parallel.
  float halfGap=.5*(upper.z+lower.z);
  float transverse=.5*(upper.z-lower.z);
  vec2 gradient=.5*(upper.xy+lower.xy);
  float falloff=.5*dx*blend/(1.5376*spread.x*spread.x);
  vec2 outward=gradient+vec2(falloff*(1.-dx*spread.y/spread.x),0.);
  float opening=halfGap-.25*blend;
  // Stretch the cap along the seam. Limit its aspect ratio as the last
  // contact flattens, so the two sides can recede without snapping.
  float scale=.18+.82*length(outward);
  float along=opening/scale;
  float radius=max(halfGap,0.);
  vec2 cap=vec2(max(0.,radius-along),transverse);
  vec2 turn=unit(cap);
  vec2 normal=mix(gradient,outward/scale,turn.x)-turn.y*.5*(upper.xy-lower.xy);
  vec3 edge=upper.z<lower.z?upper:lower;
  float join=wet*(1.-smoothstep(9.,16.,abs(transverse)))*smoothstep(.25,.85,-dot(upper.xy,lower.xy));
  pool=wet*(1.-smoothstep(-4.,0.,opening))*(1.-smoothstep(5.,26.,abs(transverse)));
  float depth=(radius-length(cap))/max(.45,length(normal));
  return vec3(unit(mix(edge.xy,unit(normal),join)),mix(edge.z,depth,join));
}

// Navigation, segmented controls and floating menus use the same contour.
// Blend the normals before sampling the glass so crossing tips have one rim.
bool lensHit(vec2 p, vec4 box) {
  return box.z>0. && all(lessThan(abs(p-box.xy),box.zw+vec2(26.)));
}
vec3 pairedLens(vec2 p, vec3 under, vec4 still, vec4 cursor, vec4 shape, float pull,
                float fixedMask, float alpha, float level, vec4 flow, vec2 phase, out vec2 coating) {
  coating=vec2(100.,0.);
  bool fixedHit=fixedMask>.001 && lensHit(p,still);
  bool glideHit=alpha>.001 && lensHit(p,cursor);
  if(!fixedHit&&!glideHit)return under;
  vec2 distances;
  vec3 a;
  float pool=0.;
  bool wet=flow.x>0.&&fixedMask>.001&&alpha>.001;
  if(wet){
    a=wetPair(p,still,cursor,shape,pull,flow,phase,distances,pool);
  }else{
    a=fixedHit?sdf(p,still,shape.x):vec3(0.,0.,100.);
    vec3 b=glideHit?sdf(p,cursor,shape.y):vec3(0.,0.,100.);
    distances=vec2(a.z,b.z);
    if((fixedHit&&glideHit)||shape.w>.001||pull>.001) {
      a=joinedLens(p,a,b,still,cursor,shape.z,shape.w,pull);
    } else if(b.z<a.z)a=b;
  }
  // The approaching pointer gently draws out the rim before a second
  // surface is present. Fade that pull into the shared contour on contact.
  if(flow.x!=0.&&abs(a.z)<12.){
    vec2 delta=p-pointer;
    float near=presence*fog(delta/vec2(107.,25.));
    float flex=near*(1.5+2.7*dot(a.xy,slip))*(1.-smoothstep(0.,8.,shape.w+pull));
    a.z-=flex;
    a.xy=unit(a.xy+2.*flex*delta/vec2(11449.,625.));
  }
  float range=12.+pull;
  float weight=1.-smoothstep(.5,range,distances.x);
  float cursorWeight=1.-smoothstep(.5,range,distances.y);
  float share=smoothstep(-range,range,distances.y-distances.x);
  vec4 box=mix(cursor,still,share);
  vec2 local=wet?mix((p-cursor.xy)/cursor.zw,(p-still.xy)/still.zw,share)
                 :(p-box.xy)/max(box.zw,vec2(1.));
  // A shared pool reflects one patch of sky, including when the older
  // surface is losing opacity. Avoid a horizontal glint down the middle.
  local.y*=1.-pool;
  vec3 c=lensSurface(p,under,a,local,level);
  float tint=weight*.089*smoothstep(-.5,4.,-a.z)*smoothstep(.65,.88,level);
  c=mix(c,vec3(.21,.61,1.),tint);
  coating=vec2(a.z,max(fixedMask*weight,alpha*cursorWeight));
  coating.y=mix(coating.y,mix(alpha,fixedMask,share),pool);
  return mix(under,c,coating.y);
}

uniform vec4 dropFixed,dropCursor,dropShape,dropLight; // two opacities, pull, depth
uniform vec2 dropClip;
bool dropHit(vec2 p) {
  return (dropLight.x>.001&&lensHit(p,dropFixed))||(dropLight.y>.001&&lensHit(p,dropCursor));
}
vec3 controlDrops(vec2 p,vec3 under,vec4 flow,vec2 phase,out vec2 coating) {
  float clip=smoothstep(0.,4.,min(p.y-dropClip.x,dropClip.y-p.y));
  return pairedLens(p,under,dropFixed,dropCursor,dropShape,dropLight.z,
                    clip*dropLight.x,clip*dropLight.y,dropLight.w,flow,phase,coating);
}
