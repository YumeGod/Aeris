precision highp float;
uniform vec2 pointer, slip, tilt, waveCenter, size;
uniform float presence, night, impact, travel;
uniform vec2 palette;
uniform float aurora;

// Hold the same horizon, photograph framing and night colour as the login
// pane opens into the inbox. Palette weights are for the lake and the sea.
const vec2 lakeOffset=vec2(-.27,.15);
const vec2 tideOffset=vec2(.15,.15);
vec2 skyFrame(vec2 uv,vec2 crop,vec2 view){
  return .5+crop*((uv-.5)*.985+view*vec2(.012,.008));
}
vec3 tone(vec3 ice,vec3 mint,vec3 apricot){
  return ice+(mint-ice)*palette.x+(apricot-ice)*palette.y;
}
vec3 skyTone(vec3 light){
  if(night<.001)return light;
  // Expose moonlit detail by brightness. Carry the sunset only where
  // the photograph is warm, including in the curved reflections.
  float value=dot(light,vec3(.24,.65,.11));
  vec3 deep=tone(vec3(.012,.037,.069),vec3(.006,.047,.066),vec3(.016,.033,.064));
  vec3 moon=deep+value*value*tone(vec3(.19,.27,.35),vec3(.185,.294,.32),vec3(.206,.269,.349));
  moon+=max(0.,light.b-light.r)*vec3(-.05,.045,.19);
  moon+=max(0.,light.g-light.r)*vec3(.0,.11,.07);
  moon+=max(0.,light.r-light.b)*vec3(.46,.15,-.12);
  moon+=max(0.,light.r-light.g)*vec3(.45,.06,.0);
  return mix(light,moon,night);
}

// Separate the strength of the reflection from the motion of the surface.
uniform float glintGain;
const float surfaceGain=.8;

// The pane and its controls see the same pressure field. xy bends transmitted
// rays in CSS pixels. z is the light collected by a crest and lost in its wake.
float bell(float t) { return exp(-t*t); }
vec3 surfaceWave(vec2 p, float lens) {
  vec3 result=vec3(0.);
  if (presence>.001) {
    vec2 delta=p-pointer;
    vec2 lag=delta+slip*mix(57.,33.,lens);
    float radius=mix(121.,66.,lens);
    float speed=length(slip);
    float pool=presence*bell(length(lag)/radius);
    vec2 dir=slip/max(.001,speed);
    float along=dot(lag,dir);
    float across=dot(lag,vec2(-dir.y,dir.x));
    float front=along+.006*across*across;
    float fold=bell((front-21.)/19.)-.72*bell((front+17.)/26.);
    result.xy=pool*(lag*(.31+.19*lens)+slip*(18.+26.*fold));
    result.z=surfaceGain*pool*(.21+speed*fold);
  }
  if (impact>.001) {
    vec2 offset=p-waveCenter;
    float r=length(offset);
    float x=(r-travel)/(13.+.032*travel);
    float rise=bell(x), fall=bell(x+1.53);
    result.xy+=offset/max(8.,r)*impact*(rise-.77*fall)*mix(19.,12.,lens);
    result.z+=impact*(rise-.8*fall);
  }
  return result;
}

// A reflected skylight spans the crown of each lens. The normal turns at
// the meniscus, so the reflection doubles back there. It moves against the
// refracted image and splits into a bright and a cool lobe under the pointer.
vec3 skylight(vec3 color, vec2 p, vec2 local, vec2 normal, float slope,
              vec2 view, float lens, float wave) {
  vec2 delta=p-pointer;
  float nearLight=presence*bell(length(delta)/mix(159.,87.,lens));
  // Keep the light in world space. Stacked controls catch different
  // parts of the same window instead of repeating a diagonal stripe.
  vec2 world=p/size-.5;
  vec2 eye=view+slip*(.15+.39*nearLight)+tilt*.86;
  vec2 crown=local*vec2(.36+.12*lens,.42);
  crown+=normal*(.76*slope)+.14*eye+.13*nearLight*delta/68.;
  crown+=vec2(.53*world.x-.23*world.y,world.y*.71+.24*world.x)*lens;
  vec3 n=normalize(vec3(crown,1.));
  vec3 ray=reflect(normalize(vec3(.23*eye,-1.)),n);
  float projection=dot(ray,vec3(.44,.86,.27));
  float window=bell((projection+.24)/.21);
  float shadow=bell((projection+.01)/.21);
  float rim=bell((projection-.76)/.085);
  float entry=.48+.52*clamp(.5-.55*local.x,0.,1.);
  float key=(window*entry+.46*rim)*(.038+.021*lens+.12*slope);
  float shade=shadow*(.031+.013*lens+.063*slope);
  // A much nearer source has its own parallax. Its hot spot travels
  // through the curved face, including on slow drags and touch holds.
  float u=(delta.x+.32*delta.y)/mix(128.,80.,lens);
  float caustic=u+.34*ray.y+.32*ray.x+.27*slip.x;
  nearLight*=glintGain;
  float highlight=nearLight*(.036+.13*lens+.19*slope)*bell(caustic/.38);
  shade+=nearLight*(.065+.04*lens+.12*slope)*bell((caustic+.49)/.35);
  // A compact moving arc is the image of the distant horizon in the
  // turned-over outer surface. It doesn't outline the full perimeter.
  if (slope>0.) {
    float horizon=ray.y+.41*ray.x-.18*eye.x+.34*eye.y+.32*wave;
    float arc=bell((horizon-.28)/.22);
    key+=slope*arc*.26;
    highlight+=slope*arc*.16*nearLight;
    shade+=slope*bell((horizon-.56)/.23)*.23;
  }
  float strength=.069+.029*lens+.096*slope;
  highlight+=max(wave,0.)*strength*.75*(glintGain/.58);
  shade+=max(-wave,0.)*strength;
  color*=1.-shade*vec3(1.,.81,.58);
  vec3 source=mix(vec3(.90,.975,1.),vec3(.31,.49,.64),night);
  // Leave room for colour when a button reflects an already bright pane.
  vec3 base=color+source*key;
  float luminance=dot(base,vec3(.24,.65,.11));
  return base+source*highlight*(1.-.52*smoothstep(.72,1.,luminance));
}
