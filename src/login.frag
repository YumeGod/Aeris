varying vec2 uv;
uniform sampler2D scenery, water;
uniform bool controlsPass, overlay, innerDrop;
uniform vec4 shell, bounds, lenses[LENS_COUNT];
uniform vec4 profiles[LENS_COUNT]; // radius, opacity, signed role (negative entering), focus
uniform vec2 limits[LENS_COUNT]; // clip at the control's own scroll viewport
uniform int count;
uniform vec2 flow;
uniform vec2 pane; // corner radius, opacity
#ifdef WORKSPACE
uniform vec4 wing;
uniform vec2 wingPane, dropSides;
uniform vec2 sides[LENS_COUNT];
#else
uniform vec4 toolBounds;
#endif

float band(float d, float width) { float a=d/width; return exp(-a*a); }
vec2 mirrorUV(vec2 p) { return 1.-abs(1.-mod(p,2.)); }

// Mirror refracted rays that leave the photograph on narrow viewports.
vec3 sky(vec2 p, float blur) {
  vec2 offset=(1.-skyCrop)*(lakeOffset*palette.x+tideOffset*palette.y);
  vec2 st=mirrorUV(skyFrame(p/size,skyCrop,gaze)+offset);
  vec3 scene=mix(texture2D(scenery,st,blur).rgb,texture2D(water,st,blur).rgb,aurora);
  return skyTone(mix(scene,vec3(.82,.88,.94),plain));
}
vec3 reflectedSky(vec2 env) {
  vec2 st=mirrorUV(env);
  vec3 scene=texture2D(scenery,st,-1.2).rgb;
  vec3 light=texture2D(water,st,-1.2).rgb;
  return skyTone(mix(scene,light,.58+.42*aurora-.28*(palette.x+palette.y)));
}
vec3 inside(vec3 c, vec2 rel, float amount) {
  // Hold contrast behind the actual text, leaving the rim clear.
  vec3 day=c+c*(1.-c)*vec3(.25,.31,.36);
  day=mix(day,vec3(.90,.973,1.),.105-.035*rel.y-.028*rel.x);
  float lum=dot(day,vec3(.24,.65,.11));
  day+=max(0.,.725-lum)*.65;
  vec3 dark=mix(c,vec3(.068,.112,.177),.22);
  return mix(c,mix(day,dark,night),amount);
}

// First pass: the card can stretch during navigation. Its fully rendered
// surface is what every field and button subsequently refracts.
vec3 card(vec2 p, vec3 under, vec3 edge, vec4 box) {
  vec2 n=edge.xy, tangent=vec2(-n.y,n.x);
  vec2 delta=p-pointer, rel=(p-box.xy)/max(box.zw,vec2(1.));
  vec2 view=presence*(pointer/size-.5)*2.+tilt*.36;
  float hot=presence*band(length(delta),159.);
  float trail=dot(slip,tangent)*hot;
  float pressure=dot(slip,n)*hot;
  vec3 flux=surfaceWave(p,0.);
  float lean=dot(n,tilt)*band(edge.z,17.);
  float d=-edge.z+.48*pressure+flux.z*.94+lean*1.7;
  // A travelling crest confined to the outer meniscus. Follow its spatial
  // derivative with the normal so the refraction rolls before the glint.
  float pulse=0.;
  if (abs(d)<44. && dot(flow,flow)>.000001) {
    float phase=3.15*rel.y+.92*rel.x+.28*rel.x*rel.y;
    vec2 wave=vec2(cos(phase),sin(phase));
    vec2 amplitude=flow*band(d,21.);
    pulse=dot(amplitude,wave);
    float turn=dot(amplitude,vec2(-wave.y,wave.x));
    vec2 gradient=(vec2(.92,3.15)+.28*rel.yx)/max(box.zw,vec2(1.));
    n=unit(n-1.1*turn*tangent*dot(tangent,gradient));
    tangent=vec2(-n.y,n.x);
    d+=1.1*pulse;
    pressure+=.92*pulse;
    trail+=.36*turn;
  }
  float facing=dot(n,unit(vec2(-.51,-.86)+.42*view));
  const float depth=1.;
  float shadow=.118*band(d+7.5*depth,18.*depth)+.063*band(d+.9,1.7);
  vec3 behind=under*(1.-shadow*(.77-.44*facing)*vec3(.96,.72,.43)*(1.+.6*night));
  if (d<-.75) return behind;

  float rim=max(0.,d);
  float lip=12.8+pressure+.74*flux.z;
  float slope=1.-smoothstep(0.,lip,rim);
  // Snell refraction for a curved air/glass interface. The broad shoulder
  // and a small tangential lag keep the highlight ahead of the moving image.
  float a=slope*.991, b=a/1.38;
  float bend=a*sqrt(1.-b*b)-b*sqrt(1.-a*a);
  float roll=band(rim,lip*1.65);
  vec2 ray=n*(bend*(138.*depth+18.)+roll*(lip+10.*hot))+16.*slope*tangent*trail;
  // The broad face magnifies the same landscape that enters through the rim.
  // Sharpen the high-gradient rays, which otherwise select a blurry mip.
  vec2 q=p-ray-rel*vec2(21.,14.)*depth+view*depth*(15.+18.*slope);
  q-=flux.xy*(.86+.44*depth);
  q+=tilt*(7.+19.*roll)*depth;
  // The outer shoulder collects a much wider field of view. Different
  // parts of the sky compress into it as the surface rolls past the eye.
  q-=n*band(rim-.65*lip,.47*lip)*(20.+41.*depth+18.*lean)*(.86+.27*facing);
  vec3 c=sky(q,.28-3.*roll);
  if (slope>.004) {
    vec2 split=(p-q)*.024;
    c.rb=mix(c.rb,vec2(sky(q-split,-2.).r,sky(q+split,-2.).b),.75);
    c=mix(c,sky(p+1.56*ray,-2.),.59*band(rim-.44*lip,.23*lip));
  }
  vec2 reflected=.5+.84*skyCrop*((p+.55*ray+.58*flux.xy)/size-.5)-.065*view-.085*slip*hot;
  vec3 light=skyTone(texture2D(water,mirrorUV(reflected),.8).rgb);
  c=mix(c,light,.13+.12*slope+.064*hot*glintGain);
  c=inside(c,rel,smoothstep(.55,1.9*lip,rim));
  c=skylight(c,p,rel,n,slope,view,0.,flux.z);
  if (rim<lip*1.8) {
    float corner=2.*abs(n.x*n.y);
    float angle=2.54*rel.x+1.8*rel.y+.7*n.x-1.5*n.y-1.44*view.x+view.y;
    float arc=.5+.5*cos(2.35*angle+1.3*trail);
    float spec=arc*arc*arc;
    vec2 env=.5+.25*rel+.46*n*(2.15*slope-.8)+.19*view+.31*trail*tangent+.32*hot*slip;
    c=mix(c,reflectedSky(env),(.23+.37*spec+.19*corner)*band(rim-.39*lip,lip*.35));
    hot*=glintGain;
    float dip=band(rim-1.75-.3*pressure,1.07)*(.42+.53*arc+.17*hot);
    c*=1.-dip*vec3(.174,.119,.071)*(1.-.57*night);
    float sweep=.09+.16*abs(facing)+.79*spec+.34*corner+.35*hot+.14*pulse;
    float sparkle=band(rim-.6,max(.48,.53/dpr))*sweep;
    sparkle+=band(rim-lip*(.62+.11*arc+.04*flux.z),.64+.52*corner)*(.045+.54*spec+.25*hot);
    sparkle+=band(rim-2.8,1.6)*max(0.,facing)*(.088+.18*hot);
    c=mix(c,vec3(1.),clamp(sparkle*(1.-.52*night),0.,1.));
    float run=dot(delta,tangent);
    float crest=band(run-12.*trail,19.)-.52*band(run+24.*trail,26.);
    c+=vec3(.22,.29,.33)*hot*length(slip)*crest*band(rim-.69,.69);
  }
  return mix(behind,c,smoothstep(-.62,.61,d));
}

float lensLevel(vec4 profile) {
  float role=abs(profile.z);
  if(role==FIELD_ROLE)return fieldLevel(profile.w);
  if(role==ACTION_ROLE)return actionLevel;
  return role==EMBLEM_ROLE?1.06:.72;
}

float lensCoverage(float edge, float opacity) {
  return opacity*(.55*(1.-smoothstep(-1.,12.,edge))+.20*(1.-smoothstep(-4.,.5,edge)));
}

void main() {
  vec2 p=uv*size;
  if(!controlsPass) {
    vec3 base=sky(p,overlay?2.:0.);
    vec3 c=base;
    if (!overlay && pane.y>.001 && shell.z>0. && all(lessThan(abs(p-shell.xy),shell.zw+vec2(58.)))) {
      c=card(p,c,sdf(p,shell,pane.x),shell);
    }
    c=mix(base,c,pane.y);
#ifdef WORKSPACE
    if (wingPane.y>.001 && wing.z>0. && all(lessThan(abs(p-wing.xy),wing.zw+vec2(58.)))) {
      c=mix(c,card(p,c,sdf(p,wing,wingPane.x),wing),wingPane.y);
    }
#endif
    gl_FragColor=vec4(c,1.);
    return;
  }

  vec3 under=grab(p);
  vec3 c=under;
  float coverage=0.;
  bool cursor=dropHit(p);
  bool inBounds=all(greaterThan(p,bounds.xy)) && all(lessThan(p,bounds.zw));
#ifdef WORKSPACE
  // A workspace has two independently entering panes. Each control
  // already includes the opacity of the pane it belongs to.
  float visibility=1.;
  cursor=cursor && p.x>=dropSides.x && p.x<=dropSides.y;
#else
  bool inTools=all(greaterThan(p,toolBounds.xy)) && all(lessThan(p,toolBounds.zw));
  float visibility=inTools?1.:pane.y;
  inBounds=inBounds || inTools;
#endif
  if (visibility>.001 && (cursor || inBounds)) {
    // During a form swap, blend the incoming and carried lenses against
    // the same pane. Stacking two refracted highlights would cause a flash.
    float nearest=16., entering=16.;
    vec4 box=vec4(0.), other=vec4(0.);
    vec4 activeProfile=vec4(0.), nextProfile=vec4(0.);
    for (int i=0;i<LENS_COUNT;i++) {
      if (i>=count) break;
      vec4 rect=lenses[i];
      if (any(greaterThan(abs(p-rect.xy),rect.zw+vec2(13.))))continue;
      vec4 profile=profiles[i];
#ifdef WORKSPACE
      {
        vec2 side=sides[i];
        profile.y*=smoothstep(0.,4.,min(p.x-side.x,side.y-p.x));
#else
      if(overlay){
#endif
        vec2 clip=limits[i];
        profile.y*=smoothstep(0.,4.,min(p.y-clip.x,clip.y-p.y));
        if(profile.y<.001)continue;
      }
      float d=sdf(p,rect,profile.x).z;
      if(profile.z<0.) {
        if(d<entering) { entering=d; other=rect; nextProfile=profile; }
      } else if(d<nearest) {
        nearest=d; box=rect; activeProfile=profile;
      }
    }
    // dropHit is a padded rectangle for culling only. Keep the underlying
    // control and its shadow even where the rectangle contains no droplet.
    if(activeProfile.y>.001) {
      coverage=lensCoverage(nearest,activeProfile.y);
#ifdef WORKSPACE
      // An idle selection has the same profile as the fixed half of
      // a moving pair, so switching between separate strips cannot flash.
      if(activeProfile.z==5.) {
        vec2 coating;
        c=pairedLens(p,under,box,vec4(0.),vec4(activeProfile.x,0.,0.,0.),0.,
                     activeProfile.y,0.,1.06,vec4(0.),vec2(0.),coating);
      } else
#endif
      c=buttonLens(p,under,box,activeProfile.x,lensLevel(activeProfile),activeProfile.y);
    }
    if(cursor && (nearest>.001 || innerDrop)) {
      vec2 coating;
      vec3 drop=controlDrops(p,c,vec4(0.),vec2(0.),coating);
      // Inline actions stay inside their field. Other drops yield to its rim.
      float mask=innerDrop?smoothstep(1.,6.,-nearest):smoothstep(0.,4.,nearest);
#ifdef WORKSPACE
      mask*=smoothstep(0.,4.,min(p.x-dropSides.x,dropSides.y-p.x));
#endif
      c=mix(c,drop,mask);
      coverage=max(coverage,lensCoverage(coating.x,coating.y*mask));
    }
    if(nextProfile.y>.001 && entering<nearest) {
      vec3 fresh=buttonLens(p,under,other,nextProfile.x,lensLevel(nextProfile),1.);
      c=mix(c,fresh,nextProfile.y);
      coverage=max(coverage,lensCoverage(entering,nextProfile.y));
    }
  }
  if(overlay) {
    // Keep the real, displaced backdrop of floating panels. Only light the
    // rolled edge, yielding to any controls that approach the same pixels.
    if(shell.z>0.) {
      vec3 bevel=sdf(p,shell,pane.x);
      float rim=smoothstep(-.7,.6,-bevel.z)*(1.-smoothstep(3.,11.,-bevel.z));
      if(rim>.001){
        float weight=.86*rim*(1.-smoothstep(.12,.62,coverage));
        c+=weight*(lensSurface(p,under,bevel,(p-shell.xy)/shell.zw,.88)-under);
        coverage=max(coverage,.80*weight);
      }
    }
    float a=coverage*.53;
    gl_FragColor=vec4(under+(c-under)/max(.001,a),a);
  } else {
    gl_FragColor=vec4(mix(under,c,visibility),1.);
  }
}
