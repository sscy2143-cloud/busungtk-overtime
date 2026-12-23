export function PageLoadFailed() {
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-sm text-dark-600">
      <p>화면을 불러오지 못했습니다. 인터넷 연결을 확인해 주세요.</p>
      <button onClick={() => window.location.reload()} className="px-4 py-2 rounded-lg bg-primary-600 text-white">
        다시 불러오기
      </button>
    </div>
  )
}
