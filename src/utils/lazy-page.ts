import { lazy, type ComponentType } from 'react'
import { PageLoadFailed } from '../components/common/PageLoadFailed'

const KEY = 'page_reload_at'

/**
 * 화면 파일을 열 때 받는다.
 * 새 버전이 배포돼 예전 파일이 없어졌으면 한 번만 새로고침하고, 그래도 안 되면 안내를 보인다.
 * 화면을 옮길 때만 새로고침하므로 작성 중인 내용은 사라지지 않는다.
 */
export function lazyPage(load: () => Promise<ComponentType>) {
  return lazy(async () => {
    try {
      return { default: await load() }
    } catch {
      if (Date.now() - Number(sessionStorage.getItem(KEY) ?? 0) > 60_000) {
        sessionStorage.setItem(KEY, String(Date.now()))
        window.location.reload()
        return await new Promise<never>(() => {})
      }
      return { default: PageLoadFailed }
    }
  })
}
