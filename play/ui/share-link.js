/** 複製連結, from the top bar and from the free-build card. */
import { shareAddress } from './share.js';

export async function copyShareLink({ store, session }) {
  const link = new URL(`#${shareAddress(store.get())}`, location.href).href;
  try {
    await navigator.clipboard.writeText(link);
    session.notify('連結複製好了。打開它就會回到現在這組設定。');
  } catch {
    session.notify('瀏覽器不讓網頁寫剪貼簿。網址列的網址就是這組設定，直接複製它。', 'ask');
  }
}
