# YAŞ · Yüksek Askerî Şûra

**Aytmatov-Genel** · TypeScript · Node.js 24+ · SQLite · [MIT](LICENSE)

A standalone voting engine for multiplayer simulations. It snapshots the electorate, checks who still holds office and commits the decision, appointment and event log in one SQLite transaction. [English guide](README.en.md)

Bir üye oy verdikten sonra görevden ayrılırsa oyu sayılmalı mı? YAŞ, oturum açıldığında üyeleri kaydeder ve sayımda hâlâ görevde olanları dikkate alır. Aday kendi oylamasına katılamaz. Kararı görevdeki başkan kesinleştirir.

## Çalıştır

Node.js 24 veya üzeriyle doğrudan çalışır. Harici paket, sunucu veya hesap gerekmez.

```sh
git clone https://github.com/Aytmatov-Genel/YAS.git
cd YAS
npm run demo
npm test
```

[Örnek oturumda](examples/session.ts) Ece, Arda’yı aday gösterir. Deniz ve Ece evet oyu verir. Deniz sonucu kesinleştirince Arda 28 günlüğüne Genelkurmay Başkanı olur. Örnek veriler bellekte tutulur.

| Gündem | Aday koşulu | Sonuç |
| --- | --- | --- |
| Genelkurmay Başkanlığı | Etkin hizmetteki en yüksek rütbe ve diploma | 28 günlük görev |
| Bölge komutanlığı | General, etkin hizmet ve diploma | Seçilen bölgede 28 günlük görev |
| Mareşallik | General, etkin hizmet, diploma ve en az üç zafer | 56 günlük görev |
| General terfisi | Etkin hizmet, terfi uygunluğu ve rütbe sınırı | Bir kademe yükselme |

Bu bağımsız sürüm ilk YAŞ tasarımındaki süreli görevleri uygular. Rütbe modeli Albay ile Orgeneral arasındadır. Ön koşulları tamamlayan oyuncular için ana uygulama `promotion_ready` alanını günceller.

## Bir karar nasıl oluşur?

1. Başkan, savunma bakanı veya Genelkurmay Başkanı gündemi açar. Her devlette aynı anda tek gündem bulunabilir.
2. Üyeler 24 saat içinde evet, hayır veya çekimser oy verir. Her oyuncunun tek oyu vardır. Katılım eşiği üye sayısının yarısından fazlasıdır.
3. Herkes oy verdiğinde başkan erken karar verebilir. Süre sonunda yeterli katılım varsa sayım sabitlenir ve oturum başkanı bekler. Aksi halde kapanır.
4. Evet sayısı hayır sayısını aşarsa öneri geçer. Başkan değişirse veya aday uygunluğunu kaybederse oturum iptal edilir.

## Entegrasyon

[Örnek veri](examples/world.ts) ile başlayın. Kalıcılık için yeni bir dosya yoluyla `new Store('yas.sqlite')` oluşturun. [MilitaryCouncil](src/council.ts) üzerinden `view`, `open`, `vote`, `finalize` ve `cancel` çağrıları yapın. Süreleri işlemek için sunucu saatine göre `tick()` çağırın. Yazma komutlarını aynı oyuncu ve işlem anahtarıyla yinelemek önceki sonucu döndürür.

Kimliği, okuma erişimini ve oyuncu verilerini ana uygulama yönetir. Çağıranın kimliğini doğrulanmış oturumdan alın. `view` açık oyları içerir. Ham SQL erişimini yalnızca güvenilir sunucu kodunda tutun.

[Veritabanı şeması](src/council.sql) · [Test senaryoları](test/council.test.ts) · [Katkı rehberi](AGENTS.md)
