varying vec2 uv;
uniform vec2 photoRatio;
uniform sampler2D wallpaper,scenery,waterLight,rainVeil,eveningTide;
uniform vec4 shell,searchBox,composeBox,sendBox,insertBox;
uniform vec4 maildropFixed,maildropCursor,maildropShape,maildropLight;
uniform vec4 raildropFixed,raildropCursor,raildropShape,raildropLight;
uniform vec2 raildropClip;
uniform vec4 maildropLast,maildropLastLight;
uniform vec4 rowFlow,lastFlow,fieldFlow;
uniform vec2 rowPhase,lastPhase,fieldPhase;
uniform vec2 listViewport;
uniform vec4 folderBox,headerBox,emptyIcon,listAction,rowActions;
uniform vec4 syncBox,batchBox,findBox,filterBox;
uniform vec4 toolAlpha; // sync, batch, search/filter, whole inbox
uniform vec4 shortcutBox;
uniform float shortcutAlpha;
uniform vec4 actionLight; // folder, empty/load action, shortcut group, header tool
uniform vec2 searchLight;
uniform vec4 detailBox,detailLight; // radius, opacity and vertical scroll limits
uniform float opacity;
uniform float frost,lift;
uniform vec4 stack,front,rail,selectRow;
uniform float panelAlpha,controlAlpha;
// Transmission, the bevel and its reflected sky use the same photograph.
// The water-light pass is blended separately, so only normalize the photos.
vec3 skyPhoto(vec2 uv,float bias,vec2 margin){
  vec2 weight=palette/max(.001,1.-aurora);
  // Frame each landscape individually. On phones keep a ridge at the
  // left edge of the lake and a little reflected light on the right at sea.
  vec2 rainUV=uv+margin*lakeOffset;
  vec2 tideUV=uv+margin*tideOffset;
  if(weight.x>.999)return texture2D(rainVeil,rainUV,bias).rgb;
  if(weight.y>.999)return texture2D(eveningTide,tideUV,bias).rgb;
  vec3 color=vec3(0.);
  float base=1.-weight.x-weight.y;
  if(base>.001)color=base*texture2D(scenery,uv,bias).rgb;
  if(weight.x>.001)color+=weight.x*texture2D(rainVeil,rainUV,bias).rgb;
  if(weight.y>.001)color+=weight.y*texture2D(eveningTide,tideUV,bias).rgb;
  return color;
}
// Suppress fine detail under letters, but leave light at the bevel for
// the next glass passes to refract. Measure in CSS pixels at every scale.
float underPane(vec2 p,vec4 box,float radius){
  if(box.z<1.)return 0.;
  return 1.-smoothstep(-62.,14.,sdf(p,box,radius).z);
}
// A single continuous light field. The glass, including the inner surface
// of its lip, samples this same image. No white silhouette in the backdrop.
vec3 reflectedSky(vec2 env){
  vec2 uv=1.-abs(1.-abs(env));
  // The convex surface sees a broad light source outside the viewport.
  // Reflected light and the transmitted photo move in opposite directions.
  vec3 scene=skyPhoto(uv,-1.2,vec2(0.));
  vec3 bands=texture2D(waterLight,uv,-1.2).rgb;
  vec3 sky=skyTone(mix(scene,bands,.58+.42*aurora-.28*(palette.x+palette.y)));
  vec3 neutral=mix(vec3(.80,.87,.94),vec3(.13,.175,.24),night);
  sky=mix(sky,neutral,plain);
  if(photoMix>.001&&photoRatio.x>0.){
    vec4 texel=texture2D(wallpaper,(uv-.5)*photoRatio+.5);
    sky=mix(sky,mix(neutral,texel.rgb,texel.a),photoMix);
  }
  return sky;
}
// The same light field is visible in the background and the reflected
// view. The reflection has reverse parallax and follows the glass curve.
vec2 waterUV(vec2 uv,vec2 view){
  float aspect=size.x/size.y;
  vec2 crop=vec2(clamp(.52+.26*aspect,.62,1.),clamp(2.4/aspect,.65,1.));
  vec2 st=(uv-.5)*crop*.95+.5+view*vec2(.034,.024);
  vec2 lens=st+view*.018;
  st.y+=.024*sin(6.7*lens.x+2.2*lens.y)-.014*sin(9.*lens.y-2.4*lens.x);
  st.x+=.023*sin(lens.y*7.1+lens.x*4.)+.012*cos(lens.x*8.6-4.*lens.y);
  return st;
}
vec3 atmosphere(vec2 p,vec2 uv){
  float base=shell.z>0.?underPane(p,shell,38.):max(underPane(p,stack,33.),underPane(p,rail,34.));
  float face=max(base,panelAlpha*underPane(p,front,36.));
  float blur=clamp(frost*.93,0.,4.5)*face;
  vec3 result=vec3(0.);
  if(aurora<.999){
    // The photograph stays level while the nearer surface moves.
    vec2 st=skyFrame(uv,skyCrop,gaze);
    vec2 margin=1.-skyCrop;
    // Ease the fine ripples only underneath the last lines of type.
    float lake=smoothstep(.72,.82,st.y+.15*margin.y)*face*clamp(1.+frost,0.,1.);
    vec3 color=skyPhoto(st,blur+lake*dot(palette,vec2(1.25,.55)),margin);
    result=skyTone(color);
    result+=face*(1.-night)*result*(1.-result)*vec3(.22,.28,.34);
    if(night>.001){
      vec3 distant=skyPhoto(st,5.7,margin);
      float crest=max(0.,dot(color-distant,vec3(.42,.43,.15)));
      result+=night*(1.-.45*face)*vec3(.67,.81,1.)*min(.18,.85*crest);
    }
  }
  if(aurora>.001){
    vec2 st=waterUV(uv,gaze);
    vec3 color=texture2D(waterLight,st,blur).rgb;
    vec3 water=skyTone(color);
    if(night>.001){
      vec3 distant=texture2D(waterLight,st,5.7).rgb;
      float crest=max(0.,dot(color-distant,vec3(.42,.43,.15)));
      water+=night*(1.-.45*face)*vec3(.50,.86,1.)*min(.42,1.75*crest);
    }
    result=mix(result,water,aurora);
  }
  return result;
}
vec3 paper(vec2 p){
  vec2 uv=p/size;
  vec3 neutralTone=mix(vec3(.795,.845,.897),vec3(.13,.175,.24),night);
  // Bypass the atmospheric pass for a solid background or loaded photo.
  float amount=photoRatio.x>0.?photoMix:0.;
  vec3 photo=neutralTone;
  if(amount>0.){
    vec4 sampleColor=texture2D(wallpaper,(uv-.5)*photoRatio+.5);
    vec3 texel=mix(neutralTone,sampleColor.rgb,sampleColor.a);
    photo=mix(texel,mix(vec3(.93,.96,1.),vec3(.07,.137,.212),night),.18+.24*night);
    if(amount>.999)return photo;
  }
  if(plain>.999)return mix(neutralTone,photo,amount);
  return mix(mix(atmosphere(p,uv),neutralTone,plain),photo,amount);
}
uniform int layer, finalLayer;
uniform vec4 chosen,glide;
uniform vec2 glideAlpha; // rail hover, folding selection
uniform vec4 lensShape,lensClip;
uniform float lensPull;
uniform float relief,fluid,bond,rounding;
uniform vec4 neck;
uniform vec2 recovery;
uniform vec4 ripple;
uniform vec4 echo;
uniform vec2 tailGain;
vec3 soft(vec2 p,float b){
 vec3 focus=grab(p);
 if(b==0.)return focus;
 // Below the old zero-blur endpoint, recover a little local contrast
 // from the refracted background. Text never passes through this filter.
 vec2 d=vec2(1.,.52)*(b<0.?3.5:b);
 vec3 color=focus*.40;
 color+=.15*(grab(p+d)+grab(p-d)+grab(p+vec2(-d.y,d.x))+grab(p+vec2(d.y,-d.x)));
 return b<0.?focus+clamp(focus-color,-.08,.08)*min(.65,-b*.55):color;
}
float streak(float s,float center,float w){return line(s-center,w);}
float tanhApprox(float x){return x*inversesqrt(1.+x*x);}
bool isPair(){return bond>=0.&&selectRow.z>1.&&front.z>1.&&stack.z>1.;}
float attraction(){
 return smoothstep(0.,.32,bond)*(1.-smoothstep(.33,.75,bond));
}
vec2 flowingRow(vec2 point){
 vec2 loc=(point-selectRow.xy)/max(selectRow.zw,vec2(1.));
 float x=clamp(.5+.5*loc.x,0.,1.);
 float end=smoothstep(.54,1.,x);
 float along=smoothstep(.05,.94,x);
 float delayed=ripple.y;
 float current=ripple.x;
 float drift=(along-.45)*(10.*current+6.*delayed);
 drift+=(5.8*delayed-2.3*current)*sin(x*3.14159);
 float junction=front.z>0.?line(point.x-(front.x-front.z),18.):0.;
 float cling=clamp(loc.y,-1.,1.)*junction*(3.2+4.6*abs(delayed));
 if(isPair()){
   float lag=clamp(.6*delayed+.4*current,-1.,1.);
   point.y+=drift+end*lag*3.8;
   point.x+=end*((delayed-current)*1.4-2.85*attraction()*line(point.y-selectRow.y,17.));
 }else{
   point.y+=fluid*(drift-cling);
   point.x+=fluid*end*(delayed-current)*5.;
 }
 return point;
}
// Both halves inherit the exact taper at pinch-off. As each cut end
// retreats, material collects at the tip and spreads back into the surface.
vec4 meniscus(vec2 p,vec2 seat,vec2 span,float time,float side){
 float t=clamp(time,0.,1.);
 float hold=1.-t;
 float remain=hold*hold*hold*(1.+2.25*t);
 float cap=.5*remain;
 float len=max(length(span),1.);
 vec2 axis=span/len;
 float along=dot(p-seat,axis);
 float s=clamp(along/len,0.,cap);
 vec2 diff=p-(seat+span*s);
 // Once rounded, spread the tip along the rim as its height recedes.
 float flatten=smoothstep(.18,.81,t);
 vec2 scale=vec2(1.,1./(1.+1.8*flatten));
 float d=length(diff*scale);
 float taper=cos(s*3.14159265);
 float width=.48+5.75*taper*taper*taper*taper;
 float slope=-72.2566*taper*taper*taper*sin(s*3.14159265)/len;
 float bulge=smoothstep(0.,.27,t)*(1.-smoothstep(.29,.78,t));
 float spread=5.+10.*smoothstep(0.,.70,t);
 float fromTip=(s-cap)*len;
 float bead=2.65*bulge*line(fromTip,spread);
 slope-=2.*fromTip*bead/(spread*spread);
 // Carry the normal smoothly around the cap instead of clipping the highlight.
 float blend=smoothstep(.0,2.4*bulge+.025,-fromTip);
 float settle=smoothstep(.33,1.,t);
 float radius=(width+bead)*(1.-.68*settle);
 vec2 normal=unit(unit(diff*scale)*scale-axis*slope*blend*(1.-.68*settle));
 return vec4(normal,d-radius,mix(s,1.-s,side));
}
// The reader keeps the old contact while the other shoulder follows the selection.
vec4 filament(vec2 p){
 float phase=neck.y;
 float t=clamp(phase,0.,1.);
 float homing=smoothstep(1.,1.32,phase);
 float liftOff=smoothstep(.0,.64,t);
 vec2 root=vec2(front.x-front.z+1.,selectRow.y+neck.x);
 vec2 moving=vec2(selectRow.x+selectRow.z-3.7,selectRow.y-8.2*neck.z*liftOff-5.5*ripple.y);
 if(recovery.x>0.){
   vec2 span=vec2(-21.9,recovery.y);
   vec4 still=meniscus(p,root,span,recovery.x,0.);
   vec4 mobile=meniscus(p,moving,-span,recovery.x*1.16,1.);
   return still.z<mobile.z?still:mobile;
 }
 vec2 v=moving-root;
 float len=max(length(v),1.);
 vec2 axis=v/len;
 float h=clamp(dot(p-root,axis)/len,0.,1.);
 float clipEnd=.5*(1.-homing);
 float s=h<.5?min(h,clipEnd):max(h,1.-clipEnd);
 vec2 diff=p-(root+v*s);
 float pos=2.*s-1.;
 float centerRadius=.48+15.1*pow(max(.0,1.-t),1.32);
 float base=4.4+1.35*liftOff;
 float taper=sin(pos*1.5707963);
 float radius=(centerRadius+base*taper*taper*taper*taper)*(1.-smoothstep(1.10,1.37,phase));
 float rate=12.56637*base*taper*taper*taper*cos(pos*1.5707963)/len;
 vec2 normal=unit(unit(diff)-axis*rate*(1.-step(.001,abs(h-s))));
 return vec4(normal,length(diff)-radius,s);
}
// A single outer surface for the droplets and the tapering bridge.
vec4 joinedGlass(vec2 p,vec2 face){
 vec3 a=sdf(face,front,36.);
 // Inside the reader, beyond both the 79px filament band and the row's
 // 39px blend plus its maximum lateral deflection, the union is just a.
 // This also skips the second row evaluation for the cast shadow.
 if(a.z<0.&&p.x>max(front.x-front.z+80.,selectRow.x+selectRow.z+48.))
   return vec4(a,0.);
 vec2 source=flowingRow(p);
 float radius=mix(23.,selectRow.w*.96,smoothstep(-.38,.62,(p.x-selectRow.x)/selectRow.z));
 vec3 b=sdf(source,selectRow,radius);
 float reach=mix(10.,39.*rounding,bond*bond);
 float m=clamp(.5+.5*(a.z-b.z)/reach,0.,1.);
 float blend=m*m*(3.-2.*m);
 vec2 g=mix(a.xy,b.xy,m);
 float depth=mix(a.z,b.z,m)-reach*m*(1.-m);
 float norm=length(g);
 vec4 body=vec4(g/max(norm,.14),depth/max(norm,.31),blend);
 if(neck.w>0.&&abs(p.x-front.x+front.z)<79.&&min(abs(p.y-selectRow.y),abs(p.y-selectRow.y-neck.x))<155.){
   vec4 thread=filament(p);
   float k=mix(16.,6.5,smoothstep(.28,.92,neck.y));
   if(recovery.x<=0.)thread.z+=(1.-neck.w)*33.;
   else k+=4.5*smoothstep(.08,.57,recovery.x);
   float share=clamp(.5+.5*(body.z-thread.z)/k,0.,1.);
   vec2 grad=mix(body.xy,thread.xy,share);
   float dd=mix(body.z,thread.z,share)-k*share*(1.-share);
   vec4 merged=vec4(grad/max(.2,length(grad)),dd/max(.51,length(grad)),mix(body.w,thread.w,share));
   body=mix(merged,body,smoothstep(.44,1.,recovery.x));
 }
 return body;
}
// A short, dispersing capillary wave. The longest axis follows the glass edge.
// The two lobes are the bright and shaded sides of the same crest.
vec3 capillary(vec2 local,float t,float reach){
 if(t<=0.||t>=1.||abs(local.y)>reach+22.||abs(local.x)>26.)return vec3(0.);
 float envelope=smoothstep(0.,.14,t)*(1.-smoothstep(.12,1.,t))*(1.-.32*t);
 float radius=reach*t*(1.49-.49*t);
 float frontDist=length(vec2(local.x*2.7,local.y))-radius;
 float width=3.2+3.6*t;
 float crest=line(frontDist,width);
 float hollow=line(frontDist+1.62*width,1.32*width);
 float slope=crest-.59*hollow;
 float light=crest-.68*line(frontDist-1.23*width,1.37*width);
 return vec3(slope,light,slope*sign(local.y))*envelope*line(local.x,15.);
}
vec3 crystal(vec2 p,vec3 under,vec4 b,float r,float depth,float lip,float tint,float role){
 if(b.z<1.||b.w<1.)return under;
 bool liquidPair=layer==3&&isPair();
 float u=p.x-front.x+front.z;
 float joinBand=0.;
 float curl=0.;
 float surge=0.;
 float rowDist=p.y-selectRow.y;
 vec3 shimmer=vec3(0.);
 if(liquidPair&&echo.w>.0&&abs(u)<45.){
   vec3 fixedWave=capillary(vec2(u,rowDist-echo.z),echo.x,57.);
   vec3 rowWave=capillary(vec2(u+15.,rowDist),echo.y,min(50.,selectRow.w+7.));
   shimmer=(fixedWave*tailGain.x+.44*rowWave*tailGain.y)*echo.w;
 }
 float along=rowDist-selectRow.w*.38*ripple.x;
 float track=abs(ripple.w)*sin(ripple.z*3.141592);
 float passing=sign(ripple.w)*(ripple.z*184.-78.);
 vec2 shape=p;
 if(fluid>0.){
   if(layer==2&&abs(selectRow.x-b.x)<.1)shape=flowingRow(p);
   if(role==2.&&stack.z>1.&&u<65.){
     joinBand=(1.-smoothstep(20.,62.,u))*smoothstep(-50.,-8.,u);
     if(selectRow.z>0.){
       float crest=line(rowDist-passing,28.);
       float wake=line(rowDist-passing+sign(ripple.w)*31.,34.);
       surge=track*(4.5*crest-3.35*wake);
     }
     if(liquidPair){
       float centerY=rowDist+ripple.y*9.;
       float pull=line(centerY,selectRow.w*.83);
       float nearby=presence*line(pointer.y-p.y,36.)*line(pointer.x-(front.x-front.z),74.);
       float rise=line(abs(centerY)-selectRow.w,24.);
       float drawIn=2.95*attraction()*line(centerY,18.);
       curl=joinBand*(-pull*(.5+2.1*bond)-.75*rise*bond+.37*surge-.88*nearby-drawIn);
       curl-=.49*shimmer.x*joinBand;
       if(neck.w>0.){
         float relax=max(recovery.x,0.);
         float kick=recovery.x>0.?1.-smoothstep(.13,.92,relax):smoothstep(.3,.91,neck.y)-1.31*smoothstep(1.,1.22,neck.y);
         curl-=neck.w*joinBand*line(rowDist-neck.x,21.+16.*relax)*2.8*kick;
         curl+=neck.w*joinBand*line(rowDist-neck.x*.50,19.)*3.4*smoothstep(.49,.91,neck.y)*(1.-smoothstep(0.,.72,relax));
       }
     }else{
       if(selectRow.z>0.){
         float halfRow=selectRow.w;
         float v=along+(ripple.x*.6+ripple.y)*12.;
         float edge=line(abs(v)-halfRow,17.);
         float swell=line(v,halfRow*.9);
         curl=joinBand*(swell*(2.75+4.8*abs(ripple.y))-(1.45+2.4*abs(ripple.x))*edge+surge);
       }
       curl+=presence*joinBand*line(pointer.x-(front.x-front.z),81.)*line(p.y-pointer.y,44.)*2.65;
     }
     shape.x-=curl;
   }
 }
 vec3 field;
 float share=0.;
 float throat=0.;
 float unionWeight=0.;
 float silk=0.;
 if(liquidPair){
   vec4 combined=joinedGlass(p,shape);
   field=combined.xyz;
   share=combined.w;
   unionWeight=4.*share*(1.-share);
   throat=line(u+9.,32.)*line(rowDist+ripple.y*11.,selectRow.w+21.);
   depth=mix(depth,.74,share);
   tint=mix(tint,.258,share);
   lip=mix(lip,8.5,share)-2.3*unionWeight;
   if(neck.w>0.){
     float drive=abs(neck.x)*.48+23.;
     silk=neck.w*line(u+9.,23.)*line(rowDist-.5*neck.x,drive)*smoothstep(.14,.60,neck.y);
     if(recovery.x>0.){
       float nearEnd=min(abs(rowDist-neck.x),abs(rowDist));
       silk*=mix(1.,line(nearEnd,32.),smoothstep(0.,.56,recovery.x));
     }
     throat=max(throat,silk);
     lip=mix(lip,2.4,silk);
   }
 }else field=sdf(shape,b,r);
 float d=-field.z;
 if(d< -88.)return under;
 vec3 flux=surfaceWave(p,0.);
 float lean=dot(field.xy,tilt)*line(d,18.);
 d+=(flux.z*.91+lean*1.45)*(1.-silk);
 vec2 n=field.xy;
 vec2 rel=(p-b.xy)/b.zw;
 if(share>0.)rel=mix(rel,(flowingRow(p)-selectRow.xy)/selectRow.zw,share);
 vec2 delta=p-pointer;
 float proximity=presence*exp(-dot(delta,delta)/15700.);
 vec2 eye=clamp(gaze*1.8+.34*tilt,-1.,1.);
 float fold=0.;
 float gap=stack.x+stack.z-front.x+front.z;
 if(role==2.&&stack.z>1.){
   fold=relief*(1.-smoothstep(gap+2.,gap+26.,u));
   fold*=1.-smoothstep(stack.w+8.,stack.w+23.,abs(p.y-stack.y));
   if(liquidPair){
     float joinZone=1.-smoothstep(selectRow.w*.58,selectRow.w+36.,abs(rowDist+ripple.y*9.));
     fold*=(1.-share)*(1.-joinZone*clamp(bond*1.18,0.,1.));
     fold*=1.-silk;
   }
 }
 float faceLight=fluid*min(1.,fold);
 float backLight=front.z>0.&&layer==2?panelAlpha*fluid*smoothstep(-23.,12.,u):0.;
 float height=lift*depth;
 float orient=dot(n,vec2(.44,.895));
 float shine=pow(abs(orient),3.);
 // Only the exterior and the antialiased seam see the cast shadow.
 // The interior refracts the underlying image directly via soft().
 float faceAlpha=smoothstep(-.60,.50,d);
 vec3 behind=under;
 if(faceAlpha<1.){
   float soften=max(faceLight,backLight);
   float liftExtra=relief*(role==2.?.22:role==3.?.19:.05);
   vec2 lightOffset=vec2(2.0-eye.x*1.7,7.8-eye.y*1.3);
   lightOffset+=vec2(-3.6-eye.x*2.2,1.9-eye.y*2.4)*liftExtra*2.4;
   lightOffset.x-=fold*4.4;
   vec2 inc=lightOffset*(height+liftExtra);
   float castDist=liquidPair?joinedGlass(p-inc,shape-inc).z:sdf(shape-inc,b,r).z;
   float h=max(height+liftExtra,.1);
   float drop=(.117*exp(-max(castDist+h*2.4,0.)/(15.5*h))+.065*exp(-max(castDist+h*6.3,0.)/(4.8*h)));
   drop+=.085*exp(-max(.0,-d)/(2.3*h));
   float reflectLine=line(d+3.7*h,3.*h)*(.02+.094*shine)*(.49+.5*orient);
   float contact=(.108*fold+.048*relief*step(1.5,role))*exp(-max(-d-.2,0.)/(4.4*h));
   float volume=liftExtra*exp(-max(castDist+h*2.,0.)/(9.*h));
   drop+=contact+.235*volume;
   reflectLine+=volume*(.037+.34*max(0.,orient))*line(d+4.5*h,2.1*h);
   reflectLine+=fold*.106*line(d+9.6+eye.x*3.,2.8)*(.29+.33*cos(rel.y*8.+eye.y)+.27*proximity);
   // Wide panes float higher than the small controls sitting on top of them.
   drop*=1.-fluid*.115-soften*.51;
   drop*=layer==2?.79:.91;
   if(liquidPair)drop*=1.-.35*throat;
   reflectLine*=1.-fluid*.33-soften*.56;
   behind=under*(1.-drop*vec3(.91,.698,.43)*(1.+night*.7)*(.68+.2*height))+vec3(.62,.81,1.)*reflectLine;
   if(d<-.75)return behind;
 }
 float rim=max(0.,d);
 float side=clamp(1.-rim/lip,0.,1.);
 float slope=side*side*(3.-2.*side);
 float pulse=impact==0.?0.:impact*exp(-abs(length(p-waveCenter)-travel)*.028);
 float bend=0.;
 if(slope>0.){
   float arc=clamp(slope*.997+pulse*.024*slope,0.,.999);
   bend=sin(asin(arc)-asin(arc/1.38));
 }
 float center=(1.-slope);
 // Surface tension displaces just the moving edge of the lens. The
 // trailing lobe moves at a different rate, then settles as the pointer stops.
 vec2 tangent=vec2(-n.y,n.x);
 float speed=dot(slip,tangent);
 float run=dot(delta,tangent);
 float leading=line(run-24.*speed,62.);
 float wake=line(run+67.*speed,85.);
 float flow=length(slip)*(.91*leading-.69*wake)*line(dot(delta,n),135.);
 flow*=1.-min(1.,fold);
 float width=height*79.+lip*1.72;
 vec2 arcShift=n*bend*width*power*(1.+.22*pulse);
 arcShift*=1.-.72*silk;
 arcShift+=slope*(n*flow*4.2+tangent*speed*flow*2.15);
 // Optical centers pull towards the pointer. A moving highlight leaves
 // a slightly slower wake in the transmitted image.
 vec2 moveEye=eye*height*11.5;
 arcShift+=slope*(n*(7.8*proximity+8.5*flow)+tangent*speed*5.);
 // A long, low shoulder turns the background just before the sharp roll.
 // Its reach tapers towards a seam, where the two contours become one.
 float shoulder=line(rim,lip*1.81)*(1.-.95*silk)*(1.-.77*fold);
 arcShift+=n*shoulder*(lip*.97+4.8*proximity+3.4*flow)*power;
 float shoulderRoll=line(rim-lip*.65,lip*.45)*(1.-fold)*(1.-silk);
 arcShift+=n*shoulderRoll*(40.+18.*lean+16.*proximity);
 arcShift-=tilt*(6.+15.*shoulder)*height;
 vec2 q=p-arcShift-(p-b.xy)*(.005+.017*height)*power+moveEye*(.65+.64*bend);
 if(liquidPair){
   q+=(selectRow.xy-b.xy)*share*(.005+.017*height)*power;
   q+=n*throat*(1.-center)*3.8*surge;
 }
 float freeEdge=relief*(1.-min(1.,fold));
 q-=freeEdge*arcShift*(.27+.19*proximity+.08*eye.x);
 q+=freeEdge*moveEye*bend*.81;
 float rowWeight=selectRow.z>0.?1.-smoothstep(0.,35.,abs(p.y-selectRow.y)-selectRow.w):0.;
 if(fold>.001){
   float shelf=clamp(gap,14.,35.);
   float nearView=presence*tanhApprox((pointer.x-front.x+front.z)/116.);
   float sway=eye.x*1.08+nearView*1.32+proximity*.4;
   float inside=1.-smoothstep(shelf-.6,shelf+4.8,u);
   float curve=line(u-6.1,5.8);
   float face=line(u-9.8,7.2);
   float a=1.-smoothstep(0.,8.4,rim);
   float glancing=power*(.23+.77*height/1.36);
   vec2 pane=p;
   pane.x+=shelf*.16+sway*.91-1.8*rowWeight*face;
   pane.x+=glancing*((shelf+1.)*a-(4.9+rowWeight*1.1)*curve)+4.1*pulse*curve;
   pane.y+=eye.y*3.8-rel.y*3.2-(2.+eye.y)*face;
   pane.y+=glancing*curve*(5.4*rel.y+5.8*eye.y+3.8*rowWeight);
   pane.y-=rowWeight*clamp((p.y-selectRow.y)/max(1.,selectRow.w),-1.,1.)*5.8*face;
   pane.y+=proximity*4.8*line(u-11.,7.)*clamp((p.y-pointer.y)*.037,-1.,1.);
   pane.x+=fluid*line(u-8.,12.)*(2.15*surge-1.28*curl+4.2*line(along,38.)*ripple.y);
   pane.y+=fluid*curve*(8.5*ripple.x+4.45*ripple.y+2.4*surge);
   q=mix(q,pane,min(1.,fold*inside));
 }
 // Surface below the cursor relaxes slightly later than the highlight.
 if(role<2.5){
   // A deep reading pane magnifies the first pane. Couple their motion
   // weakly so two layers do not double the ripple or the text contrast.
   q-=freeEdge*flux.xy*(role==2.?.51:1.)*(1.-silk);
 }
 if(liquidPair)q+=vec2(shimmer.x*1.85,shimmer.z*1.35);
 float bodyBlur=(role==2.?1.6:.8)*frost;
 if(liquidPair)bodyBlur=mix(bodyBlur,.92*frost,share);
 bodyBlur=mix(bodyBlur,.5*frost,min(1.,fold));
 vec3 transmitted=soft(q,bodyBlur*(.33+.67*center));
 if(slope>.005){
   vec2 dispersion=arcShift*.033;
   dispersion=mix(dispersion,n*(.34+.68*slope),min(fold,1.));
   transmitted.r=grab(q-dispersion).r;
   transmitted.b=grab(q+dispersion).b;
   // Mirror coordinates beyond the viewport instead of repeating an
   // entire row of clamped edge pixels inside the glass.
   vec2 outer=p+n*width*(.34+.59*side)+moveEye;
   vec3 through=grab(size-abs(size-abs(outer)));
   transmitted=mix(transmitted,through,(.39-.22*fold)*line(rim-lip*.36,lip*.22));
 }
 if(fold>.001){
   // There is no second list bevel under the joint. Keep only the
   // shadow of the reader and the moving neck.
   float frontShadow=line(rim-3.4,3.6)*(.18+.14*rowWeight)*(1.-.66*fluid);
   transmitted*=1.-frontShadow*fold*vec3(1.,.74,.32);
 }
 // Reflect once on the pane nearest the cloud photograph. The toolbar
 // and reader then refract that reflection instead of painting it again.
 float skyWeight=(1.-aurora)*(1.-plain)*(1.-photoMix)*(1.-.5*(palette.x+palette.y));
 if(skyWeight>.001 && (role==1. || (role==2. && shell.z<=0.))){
   vec2 reflected=(p+.55*(p-q)-slip*proximity*14.)/size;
   vec2 st=waterUV(reflected,-gaze);
   vec3 light=skyTone(texture2D(waterLight,st,.4).rgb);
   float incidence=.15+.14*slope+.066*proximity;
   transmitted=mix(transmitted,light,skyWeight*incidence);
 }

 // Restore contrast under ink, after displacement. The first few pixels
 // transmit the actual scene, even when the user requests a denser pane.
 float wide=step(role,2.);
 float railBand=shell.z>0.?1.-smoothstep(rail.x,rail.x+rail.z+110.,p.x):0.;
 float baseFilm=role==1.?(.125-.055*railBand):(role==2.?.16:tint*.72);
 if(liquidPair)baseFilm=mix(baseFilm,.18,share);
 float coverage=smoothstep(1.,lip*2.,rim);
 float tintWeight=baseFilm*opacity+.022*wide-.033*rel.y-.028*rel.x;
 // A cooler wash behind type leaves the lip and moving droplets clear.
 tintWeight+=night*wide*min(.22,opacity*.55);
 vec3 dye=mix(vec3(.944,.985,1.),vec3(.068,.112,.177),night);
 if(role>2.)dye=mix(vec3(1.),vec3(.35,.56,.82),night);
 if(liquidPair)dye=mix(dye,mix(vec3(1.),vec3(.35,.56,.82),night),share);
 float faceFilm=clamp(tintWeight,.018,.79)*coverage*min(1.,opacity/.3);
 vec3 glass=mix(transmitted,dye,faceFilm);
 float luminance=dot(glass,vec3(.24,.65,.11));
 float floorLight=mix(.49,.46,railBand)+.31*luminance+.037*step(1.5,role);
 float ceiling=.097+.54*luminance+.021*railBand;
 float gain=mix((floorLight-luminance)/max(.99-luminance,.01),
                (luminance-ceiling)/max(luminance-.06,.01),night);
 vec3 paperTone=mix(vec3(.96,.987,1.),vec3(.038,.077,.126),night);
 glass=mix(glass,paperTone,clamp(gain,0.,.83)*coverage*wide);
 // Preserve detail along the bevel. Only correct a custom photo where it
 // would leave insufficient contrast under text or the toolbar symbols.
 if(photoRatio.x>0.&&photoMix>.0){
   float value=dot(glass,vec3(.254,.616,.13));
   float lightInk=max(0.,value-.23)/max(value-.095,.01);
   float darkInk=max(0.,.735-value)/max(.96-value,.01);
   float mask=smoothstep(4.,15.,rim)*(1.-slope);
   glass=mix(glass,mix(vec3(.95,.97,1.),vec3(.04,.085,.17),night),
             mask*photoMix*clamp(.78*mix(darkInk,lightInk,night),0.,.72));
 }
 // Keep the long-range light on the whole pane. Only its curved edge
 // needs the specular bands, inner caustic and reflection of the sky.
 vec3 lit=skylight(glass,p,rel,n,slope,eye,0.,flux.z);
 glass=mix(glass,lit,(role==2.?.59:1.)*(1.-.76*silk));
 if (rim < max(18.,2.*lip)) {
   proximity*=glintGain;
   vec3 core=glass;
   float corner=pow(abs(n.x*n.y)*2.,2.);
   float turn=rel.x+rel.y*.72+n.y*.78-n.x*.24-.38*flow;
   float strip=pow(max(.0,cos(2.62*turn+.82*eye.x+.48*eye.y+.14)),7.);
   float strip2=pow(max(.0,cos(3.38*turn-.62*eye.x+.87*eye.y-1.3)),3.);
   float hot=max(0.,dot(n,unit(-delta+vec2(.1))))*.68+.32;
   float flare=proximity*hot;
   float key=clamp(-orient,0.,1.);
   float caustic=max(0.,.32+.41*strip2+.25*orient+.24*corner+.34*proximity);
   float amount=clamp(.22+.25*key+strip*.74+corner*.41+.66*flare,0.,1.);
   float contrast=.9+.065*power;
   float f=clamp(.19+.32*shine+.35*strip+.21*corner,0.,1.);
   float env=mix(.43,.89,strip2)*.81+.1*proximity;
   vec3 sky=mix(vec3(.23,.468,.80),vec3(.96,.998,1.),env);
   glass=mix(glass,sky,(.082+.13*strip2)*line(rim-lip*.49,lip*.39));
   float trough=line(rim-2.06,1.12)*(.55+.37*orient+.31*strip2);
   trough+=line(rim-lip*.58,lip*.21)*(.24+.58*strip);
   glass-=vec3(.203,.146,.103)*trough*contrast*(1.-night*.76);
   glass+=vec3(.65,.827,1.)*streak(rim,lip*(.69+.06*strip),lip*.154)*(.134*caustic+.137*flare);
   glass+=vec3(.79,.922,1.)*streak(rim,lip*.91,lip*.24)*.052*caustic;
   float sharp=line(rim-.74,.592)*(.14+.94*amount+.184*f);
   sharp+=line(rim-1.23,1.12)*(.24*strip+.25*corner+.32*flare+.1*key);
   sharp+=line(rim-3.4,1.61)*(.29*strip2+.11*key)*amount;
   sharp+=line(rim-lip*(.67-.18*strip2),.56)*(.045+.68*strip2*caustic+.24*flare);
   sharp+=line(rim-lip*.42,1.38)*(.13*corner+.134*flare);
   glass=mix(glass,vec3(1.),clamp(sharp*(1.-night*.30),0.,1.));
   glass+=vec3(.76,.907,1.)*(.102*corner+.13*flare+.028*strip2)*line(rim-lip*.36,lip*.65);
   if(relief>.001){
     float sideLight=pow(max(0.,dot(n,unit(vec2(-.91,.48)+eye*.35))),4.);
     float skim=.46+.54*cos(5.4*turn+eye.x+1.74*eye.y);
     float insideRise=relief*(.103+.114*sideLight+.09*proximity+.074*strip2);
     float fineEdge=insideRise*line(rim-lip*.41,lip*.215);
     glass*=1.-fineEdge*vec3(.76,.51,.26);
     float splitLight=(.53+.4*skim+.4*proximity)*line(rim-lip*(.61+.12*strip2),.69);
     float rimLight=splitLight*(.28+.34*strip+.25*proximity)+.36*line(rim-.98,.75)*sideLight;
     glass=mix(glass,vec3(.987,1.,1.),clamp(rimLight*relief*(1.-night*.48),0.,.85));
     glass+=vec3(.68,.87,1.)*relief*line(rim-lip*.86,lip*.32)*(.046*sideLight+.078*strip2+.03*proximity);
     if(fold>.001){
       float seamFlash=line(rim-1.,.79)+.36*line(rim-6.7-.8*eye.x,1.06);
       float bead=selectRow.z>0.?line(abs(p.y-selectRow.y)-selectRow.w+5.,8.2):0.;
       float sunSpot=.12+.22*skim+.3*bead+.41*proximity+.37*corner;
       glass+=vec3(.74,.928,1.)*fold*seamFlash*sunSpot*(1.-.38*night);
       glass+=vec3(.72,.87,1.)*fold*bead*line(rim-8.,11.)*.12;
     }
   }
   if(fluid>.0){
     // Preserve a crisp outer reflection, but let the face of small controls
     // transmit more colour instead of stacking a second opaque white bevel.
     float clarity=layer==2?.6:layer==1?.55:.7;
     if(liquidPair)clarity=mix(clarity,.61,max(share,throat));
     float cut=clamp(max(clarity*fluid,.81*faceLight+.96*backLight),0.,.95);
     glass=mix(glass,core,cut);
     if(backLight>.0)glass=mix(glass,under,.35*backLight);
     float filmEdge=line(rim-.65,.54);
     float gloss=.23+.44*strip+.22*key+.32*corner;
     // The bright edge and the dimmer wake travel along the same bevel.
     glass+=vec3(.088,.121,.148)*flow*line(rim-lip*(.6+.2*flow),lip*.32);
     if(faceLight>.0){
       float sparkle=track*line(rowDist-passing,26.);
       float ends=selectRow.z>0.?line(abs(along)-selectRow.w,12.):0.;
       float tangent=line(rowDist-38.*eye.y,48.);
       float sliver=.15+.18*strip+.29*ends+.18*tangent+.39*proximity;
       float rimRun=line(rim-1.4-.48*curl,.85);
       float hotEdge=line(rim-3.-.8*surge,1.55);
       glass*=1.-line(rim-1.95,.96)*vec3(.062,.047,.014)*faceLight;
       glass+=vec3(.78,.933,1.)*(.14*rimRun+.19*hotEdge)*sparkle*faceLight*(1.-.29*night);
       gloss+=faceLight*(sliver+.78*sparkle+.19*night);
       glass+=vec3(.59,.82,1.)*night*faceLight*line(rim-1.22,.92)*(.07*ends+.24*sparkle);
     }
     if((layer==2&&abs(selectRow.x-b.x)<.1)||(liquidPair&&share>.99)){
       float skitter=line(rel.x-(2.55*ripple.z-1.08),.39)*track;
       glass+=vec3(.78,.944,1.)*skitter*line(rim-2.,2.4)*.23;
     }
     glass=mix(glass,vec3(1.),clamp(filmEdge*cut*gloss*(1.-night*.4)*(1.-.72*backLight),0.,.95));
     if(liquidPair){
       float joinStroke=unionWeight*line(u+9.,26.);
       float crest=line(rim-.78,.76);
       float glint=track*line(abs(rowDist)-(ripple.z-.25)*149.,17.);
       float arcLight=clamp(.56+glint*.65+.18*proximity,0.,1.);
       glass=mix(glass,core,(.52+.31*attraction())*joinStroke);
       glass=mix(glass,vec3(.968,1.,1.),joinStroke*crest*arcLight*(1.-.32*night));
       glass+=vec3(.71,.87,1.)*throat*line(rim-2.3,2.)*glint*.16;
       if(silk>.0){
         float caress=.49+.48*max(.0,dot(n,vec2(-.81,-.58)));
         glass=mix(glass,core,.38*silk);
         glass*=1.-silk*line(rim-1.25,1.1)*vec3(.11,.078,.038)*(1.-night);
         glass=mix(glass,vec3(.93,.99,1.),silk*line(rim-.53,.62)*caress*(1.-.29*night));
       }
     }
   }
   // The convex edge reflects a second, distant band of the same sky.
   // Its path reverses on the inside radius, concentrating a narrow caustic.
   if(rim < lip*1.6){
     float zone=1.-smoothstep(.66,1.52,rim/lip);
     vec2 horizon=.5+.34*n+.21*rel+.1*eye;
     horizon+=n*(slope-.48)*.85+tangent*(.041*flow-.08*turn);
     vec3 reflection=reflectedSky(horizon);
     float fresnel=.24+.39*slope+.22*corner;
     float arcLight=.5+.5*cos(4.8*turn-1.2*eye.x+2.1*eye.y);
     float twinkle=.34+.46*arcLight+.44*proximity+.11*pulse;
     float darkline=line(rim-lip*(.34-.06*strip),lip*.17);
     float weight=zone*(1.-.6*silk);
     glass=mix(glass,reflection,weight*fresnel*(.51+.44*arcLight));
     glass*=1.-vec3(.146,.098,.07)*darkline*twinkle*weight*(1.-night*.54);
     float thin=line(rim-.64,.55)*(.07+.69*arcLight+.36*corner);
     float focal=line(rim-lip*(.69+.12*strip-.09*flow),.86+corner*1.55);
     float focus=thin+focal*twinkle*(.06+.56*strip+.29*corner);
     glass+=weight*vec3(.88,.969,1.)*focus*(.42-.19*night);
     // Slide a bright crescent and a soft, opposing shadow along the edge.
     float crescent=pow(arcLight,4.)*(.54+.74*corner)+.73*proximity;
     glass+=weight*vec3(.85,.96,1.)*crescent*line(rim-1.18,.82)*(.37-.18*night);
     glass-=weight*vec3(.049,.039,.024)*(1.-arcLight)*line(rim-lip*.31,lip*.32);
   }
 }
 if(liquidPair&&echo.w>0.){
   float weight=(.78+.38*line(rim-3.,5.))*(1.-.47*night);
   glass+=vec3(.85,.94,1.)*weight*(.084*shimmer.y+.034*shimmer.x);
 }
 return mix(behind,glass,faceAlpha);
}
// Treat the two surfaces as one meniscus. The union is strongest at the
// facing tips so two wide rows meet at a neck, never along their entire edge.
vec3 hoverGlass(vec2 p,vec3 under,float alpha){
 // As the moving lens meets the compose button, hand the highlights to
 // the permanent lens. Leave the selection/glide bridge intact below it.
 if(alpha>0.&&lensHit(p,composeBox))alpha*=smoothstep(-3.,4.,sdf(p,composeBox,18.).z);
 float clip=smoothstep(-.5,2.,min(p.y-lensClip.x,lensClip.y-p.y));
 float fixedMask=chosen.z>0.?glideAlpha.y*mix(1.,clip,lensClip.z):0.;
 alpha*=mix(1.,clip,lensClip.w);
 vec2 coating;
 return pairedLens(p,under,chosen,glide,lensShape,lensPull,fixedMask,alpha,1.06,vec4(0.),vec2(0.),coating);
}
// The utility strip and the active command bar share the same two droplets.
vec3 stripGlass(vec2 p,vec3 under){
 if(raildropLight.x+raildropLight.y<=.001||(!lensHit(p,raildropCursor)&&!lensHit(p,raildropFixed)))return under;
 vec2 coating;
 float clip=smoothstep(0.,4.,min(p.y-raildropClip.x,raildropClip.y-p.y));
 return pairedLens(p,under,raildropFixed,raildropCursor,raildropShape,raildropLight.z,
                   clip*raildropLight.x,clip*raildropLight.y,raildropLight.w,vec4(0.),vec2(0.),coating);
}
// The reader already owns the selected row. Across the short seam where
// another row touches it, hand the edge to the vertical pair instead of
// stacking a second rim over the horizontal glass.
float rowSeam(vec2 p){
 if(!isPair()||maildropLight.x<.001||abs(maildropFixed.y-selectRow.y)>3.)return 0.;
 float gap=abs(maildropFixed.y-maildropCursor.y)-maildropFixed.w-maildropCursor.w;
 float edge=(p.y-selectRow.y)*sign(maildropCursor.y-selectRow.y)-selectRow.w;
 float level=smoothstep(.0,.48,maildropLight.x)*(1.-smoothstep(12.,34.,gap));
 return level*smoothstep(-18.,-3.,edge)*(1.-smoothstep(-75.,-34.,p.x-front.x+front.z));
}
vec3 listGlass(vec2 p,vec3 under,float clip){
 if(clip<=.001||maildropLight.y<=.001)return under;
 // Successive collisions share the middle row. Each pixel belongs to a
 // single pair, so no second bevel is drawn on top of that row.
 bool trailing=maildropLastLight.x>.001&&(p.y-maildropFixed.y)*(maildropLast.y-maildropFixed.y)>0.;
 vec4 cursor=trailing?maildropLast:maildropCursor;
 if(!lensHit(p,cursor)&&!(maildropLight.x>.001&&lensHit(p,maildropFixed)))return under;
 vec4 shape=trailing?vec4(maildropShape.x,maildropLastLight.y,0.,maildropLastLight.z):maildropShape;
 vec2 coating;
 vec3 pair=pairedLens(p,under,maildropFixed,cursor,shape,trailing?maildropLastLight.w:maildropLight.z,
     maildropLight.x,trailing?maildropLastLight.x:maildropLight.y,maildropLight.w,
     trailing?lastFlow:rowFlow,trailing?lastPhase:rowPhase,coating);
 if(isPair())clip*=max(rowSeam(p),smoothstep(-1.,9.,sdf(p,selectRow,23.).z));
 return mix(under,pair,clip);
}
// Neighbouring tap targets can touch. Shade only the closest surface so
// the small buttons keep a clear gap instead of stacking bright rims.
void nearbyTool(vec2 p,vec4 box,float alpha,inout vec4 nearest,inout float gain,inout float distanceToEdge){
 if(alpha<.002||box.z<1.)return;
 vec2 d=abs(p-box.xy)-box.zw;
 float edge=max(d.x,d.y);
 if(edge<distanceToEdge){
   nearest=box;
   gain=alpha;
   distanceToEdge=edge;
 }
}
vec3 headingTools(vec2 p,vec3 under){
 vec4 box=vec4(0.);
 float gain=0.,edge=11.;
 nearbyTool(p,syncBox,toolAlpha.x,box,gain,edge);
 nearbyTool(p,batchBox,toolAlpha.y,box,gain,edge);
 nearbyTool(p,findBox,toolAlpha.z,box,gain,edge);
 nearbyTool(p,filterBox,toolAlpha.z,box,gain,edge);
 if(gain<.002)return under;
 float radius=min(19.,min(box.z,box.w));
 // Offline mode can add a reconnect caption to the sync button.
 box.zw=vec2(box.z>box.w+4.?box.z:radius,radius);
 return buttonLens(p,under,box,radius,.72,.72*gain);
}
void main(){
 vec2 p=uv*size;
 vec3 c;
 if(layer==0){
   c=paper(p);
 }else{
   c=grab(p);
   if(layer==1){
     if(shell.z>0.){
       c=crystal(p,c,shell,38.,.94,12.5,.123,1.);
     }else if(panelAlpha<1.){
       vec3 backdrop=c;
       c=crystal(p,c,rail,36.,.98,8.,.045,1.);
       c=crystal(p,c,stack,33.,.86,8.2,.168,1.);
       c=mix(c,backdrop,smoothstep(.36,1.,panelAlpha));
     }
   }
   if(layer==2){
     vec3 behindInbox=c;
     if(!isPair())c=crystal(p,c,selectRow,23.,.74,8.5,.258,3.);
     c=hoverGlass(p,c,glideAlpha.x);
     c=buttonLens(p,c,composeBox,18.,actionLevel,1.);
     c=stripGlass(p,c);
     if(dropHit(p)){
       vec2 coating;
       c=controlDrops(p,c,vec4(0.),vec2(0.),coating);
     }
     c=buttonLens(p,c,searchBox,21.,fieldLevel(searchLight.y),searchLight.x);
     c=headingTools(p,c);
     if(actionLight.x>.001){
       vec4 title=folderBox;
       title.z+=9.;
       c=buttonLens(p,c,title,21.,.58,actionLight.x*.82);
     }
     if(actionLight.w>.001)c=buttonLens(p,c,headerBox,21.,.72,actionLight.w*.82);
     if(maildropLight.y+actionLight.y+actionLight.z+shortcutAlpha>.001){
       float clip=smoothstep(0.,6.,min(p.y-listViewport.x,listViewport.y-p.y));
       c=listGlass(p,c,clip);
       c=buttonLens(p,c,listAction,24.,.72,actionLight.y*clip);
       c=buttonLens(p,c,emptyIcon,19.,.72,actionLight.y*clip);
       c=buttonLens(p,c,rowActions,18.,.64,(.73-.52*shortcutAlpha)*actionLight.z*clip);
       if(shortcutAlpha>.001)c=buttonLens(p,c,shortcutBox,19.,.65,shortcutAlpha*clip);
     }
     c=mix(behindInbox,c,toolAlpha.w);
   }
   if(layer==3&&panelAlpha>0.)c=mix(c,crystal(p,c,front,36.,1.18,10.5,.185,2.),panelAlpha*(1.-rowSeam(p)));
   if(layer==4){
     vec3 behindTools=c;
     if(dropHit(p)){
       vec2 coating;
       c=controlDrops(p,c,fieldFlow,fieldPhase,coating);
     }
     c=buttonLens(p,c,sendBox,22.,actionLevel,1.);
     c=buttonLens(p,c,insertBox,25.,.58,.73);
     if(detailLight.y>.001){
       float inset=min(p.y-detailLight.z,detailLight.w-p.y);
       c=buttonLens(p,c,detailBox,detailLight.x,.70,detailLight.y*smoothstep(0.,5.,inset));
     }
     c=stripGlass(p,c);
     c=mix(behindTools,c,controlAlpha*panelAlpha);
   }
   if(layer==finalLayer){
     float grain=fract(sin(dot(gl_FragCoord.xy,vec2(12.9898,78.233)))*42283.36);
     c+=(grain-.5)*.007;
   }
 }
 gl_FragColor=vec4(c,1.);
}
