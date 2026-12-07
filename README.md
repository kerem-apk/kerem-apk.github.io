# APK Yayınları (ValoStore & ÇanakkaleNext)

Arkadaşlarınla Android APK dosyalarını 7/24 paylaşmak için sade, GitHub Pages tabanlı indirme sitesi, uygulama bazlı anlık bildirim desteği (Cloudflare Workers) ve yalnızca bu bilgisayarda çalışan yerel yönetim paneli.

## Güvenlik Mantığı

- **Arkadaşlarının gördüğü site (`docs/`)** tamamen statik ve salt okunurdur. Site üzerinde yükleme, ekleme veya silme ekranı yoktur.
- **Yönetim paneli (`admin/`)** yalnızca bu bilgisayarda `127.0.0.1` (localhost) üzerinde çalışır; dışarıdan veya aynı Wi-Fi ağından erişilemez.
- **Bildirim gizli anahtarları (`admin/push-secret.json`)** `.gitignore` içindedir, hiçbir zaman GitHub'a gönderilmez; bildirim gönderme yetkisi yalnızca bu bilgisayardadır.

## Anlık Bildirim Kurulumu (Tek Seferlik — Ücretsiz Cloudflare Workers)

1. `yonetim.bat` dosyasına çift tıklayıp yerel yönetim panelini aç.
2. **Anlık Bildirimler (Cloudflare) → Bildirim Kurulumunu Aç** de.
3. **1. Anahtarları Otomatik Oluştur** butonuna tıkla (VAPID anahtarları ve Admin Secret otomatik üretilir).
4. **2. Worker Kodunu Kopyala** butonuna tıkla (`worker/worker.js` kopyalanır).
5. Ücretsiz [Cloudflare Dashboard](https://dash.cloudflare.com/) hesabında:
   - **Workers & Pages → Create → Create Worker** (ör. `kerem-apk-push`) → **Deploy** → **Edit code** içine kodu yapıştırıp tekrar **Deploy** de.
   - Worker'ın **Settings → Bindings → Add → KV Namespace** kısmında Variable name **`SUBSCRIPTIONS`** olarak yeni bir KV oluşturup bağla.
   - Worker'ın **Settings → Variables and Secrets** kısmına paneldeki 4 değeri (`ALLOWED_ORIGIN`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_JWK`, `ADMIN_SECRET`) ekle (`VAPID_PRIVATE_JWK` ve `ADMIN_SECRET`'i **Secret** seç) → **Deploy**.
6. Worker adresini (`https://kerem-apk-push.<hesabin>.workers.dev`) paneldeki kutuya yapıştırıp **Kaydet ve Test Et** butonuna bas.
7. Sağ üstten **GitHub'a Yayınla** butonuna bas.

Artık arkadaşların sitede istedikleri uygulamanın **Bildirim Aç** tuşuna bastığında, sen o uygulamaya yeni APK ekleyip **GitHub'a Yayınla** dediğin an tarayıcı kapalı olsa bile telefonlarına `"<Uygulama> uygulamasından yeni APK geldi!"` bildirimi düşer.

## Yeni APK Nasıl Eklenir?

1. `yonetim.bat` dosyasına çift tıkla.
2. Mevcut bir uygulamayı seç veya **`+ Yeni Uygulama Ekle`** seçeneğiyle yeni uygulama oluştur.
3. Uygulama tanımını gir/düzenle ve `.apk` dosyasını seç.
4. **Debug** veya **Release** seç (**Release** seçtiğinde **Versiyon No** kutusu açılır).
5. **APK Ekle** butonuna bas, ardından sağ üstten **GitHub'a Yayınla** butonuna bas (site güncellenince bildirim otomatik gönderilir).
