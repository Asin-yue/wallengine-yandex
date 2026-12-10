# WallEngine — Live Wallpapers (Yandex Browser MV3) v1.4.1

**Русский** | [English](#wallengine--live-wallpapers-yandex-browser-mv3-v141-en)

Живые обои в стиле **Wallpaper Engine** (`Web`, `Video`, базовый `2D Scene`) на Новой вкладке **Яндекс Браузера** и в поисковиках — полностью офлайн, без сторонних программ, без доступа к истории и со встроенной блокировкой «Промо» в поиске Яндекса.

---

## Скриншоты / Screenshots

![WallEngine New Tab](./screenshots/01-newtab-hero-en.png)
![Aurora Colors & Mini-Player](./screenshots/02-aurora-colors-and-player-hover.png)
![Menu Themes & Color Customizer](./screenshots/03-menu-themes-customizer-en.png)
![Light Theme & Wallpaper Library](./screenshots/04-menu-light-library-en.png)
![Russian UI & Frosted Glass Drawer](./screenshots/05-interface-ru-glass.png)

---

## Возможности

- **Web-обои (`HTML / CSS / JS / WebGL`):**
  - Изолированная песочница (`sandbox.html`) с поддержкой Wallpaper Engine Web API:
    - динамические настройки из `project.json` (`bool`, `slider`, `color`, `combo`, `text`, `file`);
    - встроенный тестовый трек + живой **мини-плеер** для вкладок (YouTube, YouTube Music, Spotify Web, Яндекс Музыка, SoundCloud, VK, Twitch);
    - аудиовизуализатор `wallpaperRegisterAudioListener` на 128 полос (`Выкл` / `Тест-волна` / `Микрофон / Stereo Mix`);
    - режимы поведения при скрытии вкладки (`Пауза` / `Выгружать сцену` / `Не останавливать`).
- **Video-обои (`.mp4`, `.webm`, `.mkv`, `.mov`, `.m4v`, `.ogv`):**
  - Масштабирование `cover` / `contain`, громкость, скорость воспроизведения и автопауза при скрытии вкладки.
- **Базовый 2D `Scene` (`.pkg` / `.tex`):**
  - Встроенный JS-распаковщик `.pkg` и декодер `.tex` для 2D-слоёв, параллакса от курсора и частиц *(проприетарные DirectX/HLSL-шейдеры и `SceneScript` в браузере не эмулируются; такие обои отмечаются бейджем `SCENE ⚠`)*.
- **Импорт любых файлов и архивов:**
  - Drag & Drop или выбор файла/папки: `.zip`, `.rar`, `.7z`, `.tar`, `.tar.gz`/`.tgz`, `.bz2`, `.xz`, видеофайлы, `.pkg`, отдельные `.html` и папки Steam Workshop (`...\steamapps\workshop\content\431960`).
  - Локальная база `IndexedDB`: фильтры, поиск по названию и тегам, индикатор памяти, кнопка очистки осиротевшего кэша и полная очистка библиотеки.
- **Новая вкладка Яндекс Браузера (`Ctrl+T`):**
  - Автоматический перехват Новой вкладки (в обход ограничения `chrome_url_overrides` в Яндекс Браузере; включается и отключается в разделе **«Новая вкладка (Яндекс)»**) + запуск вручную по иконке расширения.
- **Виджеты на новой вкладке:**
  - Стеклянная перетаскиваемая строка поиска (работает через ваш поисковик по умолчанию).
  - Панель **закреплённых сайтов** строго без истории браузера (ручное добавление, закрепление из открытых вкладок, опциональное отображение системных `pinned tabs`).
  - Перетаскиваемый **мини-плеер** с обложкой, перемоткой по шкале и кнопками `⏮ / ⏯ / ⏭`.
- **Обои в поисковиках + Блокировка «Промо» и рекламы:**
  - Живой фон позади результатов **Яндекс (`ya.ru` / `yandex.ru`)**, **Google**, **Bing** и **DuckDuckGo** с затемнением для читаемости карточек.
  - Скрытие рекламных блоков **«Промо»** в выдаче Яндекса (и рекламы в Google/Bing) без ложного скрытия обычных результатов + статический сетевой фильтр `declarativeNetRequest` (27 правил для рекламных сетей и трекеров) + счётчик скрытых элементов на иконке.
  - Анти-реклама настраивается в разделе **«Поиск и анти-реклама»** и продолжает работать даже при выключенных обоях в поисковиках.
- **Выдвижное меню и темы оформления:**
  - 10 сворачиваемых секций (с режимом аккордеона), 5 тем (*Стекло*, *Минимализм*, *Неон*, *Светлая*, *Карточки*), кастомизация цветов, прозрачности, blur и скругления, авто-акцент под активные обои, **RU / EN** интерфейс.

## Установка в Яндекс Браузер

1. Скачайте готовый архив `wallengine-yandex-1.4.1.zip` со страницы [**Releases**](../../releases) (или скачайте репозиторий: `Code → Download ZIP`).
2. **Распакуйте** архив в постоянную папку на диске (например, `C:\Extensions\WallEngine-Yandex`) — **не удаляйте** эту папку после установки.
3. Откройте в Яндекс Браузере страницу `browser://extensions/`.
4. Включите **«Режим разработчика»** (`Developer mode`).
5. Нажмите **«Загрузить распакованное расширение»** и выберите папку с файлом `manifest.json`.
6. Откройте новую вкладку (`Ctrl+T`) или нажмите по иконке **WallEngine** на панели; настройки открываются кнопкой **«Обои»** (`Alt+W`) в правом нижнем углу.

## Приватность и сторонние библиотеки

- Подробности обработки данных описаны в [PRIVACY.md](./PRIVACY.md): расширение не собирает историю, поисковые запросы и телеметрию, ничего не отправляет на внешние серверы.
- В `vendor/` используются неизменённые клиентские библиотеки:
  - **JSZip v3.10.1** (MIT / GPLv3) — быстрая распаковка `.zip`.
  - **libarchive.js v2.0.2** (MIT / BSD libarchive WebAssembly) — локальная распаковка `.rar`, `.7z`, `.tar`, `.gz`, `.bz2`, `.xz` внутри Web Worker.

# Донат

https://yoomoney.ru/fundraise/1M3CM8D5KT5.261211
---

# WallEngine — Live Wallpapers (Yandex Browser MV3) v1.4.1 (EN)

[Русский](#wallengine--live-wallpapers-yandex-browser-mv3-v141) | **English**

Bring **Wallpaper Engine** style live wallpapers (`Web`, `Video`, basic `2D Scene`) to your **Yandex Browser** New Tab page and search engines — 100% offline, with zero browsing history access and built-in Yandex Search "Promo" & ad blocking.

## Features

- **Web Wallpapers (`HTML / CSS / JS / WebGL`):**
  - Isolated sandbox runner (`sandbox.html`) with Wallpaper Engine Web API compatibility:
    - dynamic settings parsed from `project.json` (`bool`, `slider`, `color`, `combo`, `text`, `file`);
    - built-in demo test track + **browser-tab mini-player** (YouTube, YouTube Music, Spotify Web, Yandex Music, SoundCloud, VK, Twitch);
    - 128-band `wallpaperRegisterAudioListener` visualizer (`Off` / `Synthetic Wave` / `Microphone / Stereo Mix`);
    - tab-visibility power-saving modes (`Pause` / `Unload` / `Keep running`).
- **Video Wallpapers (`.mp4`, `.webm`, `.mkv`, `.mov`, `.m4v`, `.ogv`):**
  - `cover` / `contain` scaling, volume, playback rate, and automatic pause on hidden tabs.
- **Basic 2D `Scene` (`.pkg` / `.tex`):**
  - Built-in JS `.pkg` unpacker and `.tex` decoder for 2D layers, cursor parallax, and particles *(proprietary DirectX/HLSL shaders and `SceneScript` are not emulated in browsers; marked with `SCENE ⚠`)*.
- **All-Format File & Archive Import:**
  - Drag & drop or pick archives, files, or folders: `.zip`, `.rar`, `.7z`, `.tar`, `.tar.gz`/`.tgz`, `.bz2`, `.xz`, standalone videos, `.pkg`, `.html`, and Steam Workshop directories (`...\steamapps\workshop\content\431960`). All assets stay strictly local in `IndexedDB`.
- **Yandex Browser New Tab Integration (`Ctrl+T`):**
  - Automatic New Tab redirect (working around Yandex Browser's `chrome_url_overrides` restriction; toggleable under **Yandex Browser New Tab**) plus one-click launch from the toolbar icon.
- **New Tab Widgets:**
  - Draggable frosted search bar powered by your default search engine (`chrome.search`).
  - Zero-history **Pinned Sites** panel (manual URL/title, 1-click pin from open tabs, optional system `pinned tabs` mirror).
  - Draggable **Mini-Player** with album art, timeline scrub bar, and `⏮ / ⏯ / ⏭` controls.
- **Search Wallpapers & "Promo"/Ad Blocker:**
  - Translucent live wallpaper layer behind Yandex (`ya.ru` / `yandex.ru`), Google, Bing, and DuckDuckGo search pages.
  - Toggleable hiding of Yandex Search "Promo" ads (and Google/Bing ads) without hiding organic results, static MV3 `declarativeNetRequest` ad/tracker blocking (27 rules), and badge counter — works even with search wallpapers disabled.
- **Collapsible Drawer & Themes:**
  - 10 animated accordion sections, 5 built-in themes (*Glass*, *Minimal*, *Neon*, *Light*, *Floating Cards*), live color pickers, opacity, blur, corner radius, wallpaper-adaptive accent colors, and **RU / EN** UI.

## Installation in Yandex Browser (Developer Mode)

1. Download **`wallengine-yandex-1.4.1.zip`** from [**Releases**](../../releases) (or use `Code → Download ZIP`).
2. **Extract** the archive to a permanent folder on your drive (for example, `C:\Extensions\WallEngine-Yandex`) — **do not delete** this folder afterwards.
3. Open `browser://extensions/` in Yandex Browser.
4. Enable **Developer mode**.
5. Click **Load unpacked** and select the extracted folder containing `manifest.json`.
6. Open a New Tab (`Ctrl+T`) or click the **WallEngine** toolbar icon; click **Wallpapers** (`Alt+W`) in the bottom-right corner to open settings.

## Privacy & Third-Party Libraries

- See [PRIVACY.md](./PRIVACY.md): no browsing history, search queries, telemetry, or external uploads.
- Bundled unmodified client-side libraries under `vendor/`:
  - **JSZip v3.10.1** (MIT / GPLv3) for `.zip` extraction.
  - **libarchive.js v2.0.2** (MIT / BSD libarchive WebAssembly) for `.rar`, `.7z`, `.tar`, `.gz`, `.bz2`, `.xz` extraction inside a local Web Worker.

## Donate

https://yoomoney.ru/fundraise/1M3CM8D5KT5.261211

## License

[MIT](./LICENSE)
