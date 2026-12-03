# APK Yayınları (ValoStore & ÇanakkaleNext)

Arkadaşlarınla Android APK dosyalarını 7/24 paylaşmak için sade, GitHub Pages tabanlı indirme sitesi ve yalnızca bu bilgisayarda çalışan yerel yönetim paneli.

## Güvenlik Mantığı

- **Arkadaşlarının gördüğü site (`docs/`)** tamamen statik ve salt okunurdur. Site üzerinde yükleme, ekleme veya silme ekranı yoktur.
- **Yönetim paneli (`admin/`)** yalnızca bu bilgisayarda `127.0.0.1` (localhost) üzerinde çalışır; dışarıdan veya aynı Wi-Fi ağından erişilemez.
- GitHub'a gönderim (`git push`) yalnızca bu cihazdaki Git yetkinle yapılır.

## İlk Kurulum (Tek Seferlik — GitHub Pages)

1. GitHub'da **boş** ve **Public** yeni bir repo oluştur (ör. `apk-yayinlari`).
2. Bu klasördeki `yonetim.bat` dosyasına çift tıkla; tarayıcıda yönetim paneli açılır.
3. Panelin üstündeki GitHub alanına repo adresini yapıştır (`https://github.com/kullaniciadi/apk-yayinlari.git`) ve **Bağla** butonuna tıkla.
4. Sağ üstten **GitHub'a Yayınla** butonuna bas (ilk seferde GitHub giriş penceresi açılırsa giriş yap).
5. GitHub'da repo sayfana gir: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / Folder: `/docs` → Save**.
6. 1-2 dakika içinde `https://kullaniciadi.github.io/apk-yayinlari/` adresi 7/24 açılır; linki arkadaşlarına atabilirsin.

## Yeni APK Nasıl Eklenir?

1. `yonetim.bat` dosyasına çift tıkla.
2. Mevcut bir uygulamayı (`ValoStore`, `ÇanakkaleNext`) seç veya **`+ Yeni Uygulama Ekle`** seçeneğiyle yeni uygulama oluştur.
3. Uygulama tanımını gir/düzenle ve `.apk` dosyasını seç.
4. **Debug** veya **Release** seç (**Release** seçtiğinde **Versiyon No** kutusu açılır).
5. **APK Ekle** butonuna bas (önceki sürümler sürüm geçmişinde saklanır, en yeni sürüm üstte gösterilir).
6. Sağ üstten **GitHub'a Yayınla** butonuna bas.

> **Not:** GitHub standart git depolarında tek dosya için 100 MB sınırı uygular. APK dosyalarının 100 MB altında olması gerekir.
