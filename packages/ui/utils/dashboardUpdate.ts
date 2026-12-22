// Apply the new app cache before Versions.vue reloads the upgraded dashboard.
export async function updateDashboardServiceWorker(): Promise<void> {
  if (!('serviceWorker' in navigator)) return

  const registration = await navigator.serviceWorker.getRegistration()
  if (!registration) return

  await registration.update()
  const worker = registration.installing || registration.waiting
  if (!worker) return

  await new Promise<void>((resolve, reject) => {
    const onStateChange = () => {
      if (worker.state === 'installed') {
        // Only this user-requested upgrade skips the normal update prompt.
        worker.postMessage({ type: 'SKIP_WAITING' })
      } else if (worker.state === 'activated' || worker.state === 'redundant') {
        worker.removeEventListener('statechange', onStateChange)
        if (worker.state === 'activated') {
          resolve()
        } else {
          reject(new Error('Dashboard service worker update failed'))
        }
      }
    }

    worker.addEventListener('statechange', onStateChange)
    onStateChange()
  })
}
