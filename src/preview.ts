// Only the standalone preview builder defines this object. Neither a URL
// parameter nor the normal Vite modes can turn the simulation on.
export const preview: {
  images: Readonly<Record<string, string>>
  username: string; password: string; invite: string; adminKey: string
  newUser: string; external: string; appCode: string
} | undefined = import.meta.env.AERIS_LOCAL_PREVIEW

export function previewEntry() {
  if (!preview) return
  const view = new URLSearchParams(location.search).get('show')
  if (view === 'providers') return 'login'
  if (view === 'connect' || view === 'create' || view === 'login') return view
}
