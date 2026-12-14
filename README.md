<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=170&section=header&text=Coursera%20Quiz%20Solver&fontSize=42&fontColor=ffffff&fontAlignY=38&animation=fadeIn" width="100%" alt="Coursera Quiz Solver Banner" />

<br />

<img src="icons/icon128.png" width="96" height="96" alt="Coursera Quiz Solver Logo" />

<br /><br />

<a href="https://github.com/ompatil0007">
  <img src="https://readme-typing-svg.demolab.com?font=Inter&weight=600&size=20&duration=2800&pause=900&color=A5B4FC&center=true&vCenter=true&width=580&lines=Modern+Glassmorphic+Chrome+Extension+(Manifest+V3);Powered+by+Google+Gemini+%26+Groq+Cloud+AI;Automatic+Primary+%2B+Backup+Key+Failover;Built+%26+Maintained+by+Om+Patil+(%40ompatil0007)" alt="Animated Typing Subtitle" />
</a>

<br /><br />

![Manifest V3](https://img.shields.io/badge/Manifest-V3-4f46e5?style=for-the-badge&logo=googlechrome&logoColor=white)
![Version](https://img.shields.io/badge/Version-3.2.0-0ea5e9?style=for-the-badge)
![Gemini AI](https://img.shields.io/badge/Google-Gemini-7c3aed?style=for-the-badge&logo=googlegemini&logoColor=white)
![Groq](https://img.shields.io/badge/Groq-Cloud_AI-10b981?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-f59e0b?style=for-the-badge)

</div>

---

## ✨ Highlights

| Feature | Description |
| :--- | :--- |
| 🎨 **Modern Glassmorphic UI** | Sleek dark Material/Meta-inspired popup & options UI with segmented provider tabs, shimmer CTA, loading spinners, and password visibility toggles. |
| 🤖 **Dual AI Providers** | Switch live between **Google Gemini** and **Groq** right from the popup. |
| 🔁 **Automatic Key Failover** | Supports both `AIza...` and `AQ....` Gemini keys with automatic backup failover if the primary key hits a quota or error. |
| 📝 **All Question Types** | Detects and fills **single-choice (radio)**, **multi-choice (checkbox)**, and **text/numeric** inputs on Coursera quiz pages. |
| 🔒 **100% Transparent** | Clean, unobfuscated JavaScript with zero third-party license servers or telemetry. |

---

## 🧠 How It Works

```mermaid
flowchart LR
    A["Coursera Quiz Page"] -->|Extract DOM Questions| B["content.js"]
    B -->|SOLVE_QUESTIONS| C["background.js"]
    C -->|Gemini / Groq API| D["AI Model"]
    D -->|Structured JSON Answers| C
    C -->|Apply & Show Toast| B
    B -->|Review & Submit| A
```

---

<details>
<summary><b>📦 Supported AI Models & Keys</b></summary>

<br />

### Google Gemini (`AIza...` or `AQ....`)
- `gemini-3.5-flash-lite` — Best Free Quota *(default)*
- `gemini-flash-lite-latest` — Auto-Updated Free
- `gemini-3.5-flash` — Free
- `gemini-3.6-flash` — Free
- `gemini-3.8-flash` — Free

### Groq Cloud (`gsk_...`)
- `openai/gpt-oss-20b` — Best Free Quota & Speed *(default)*
- `openai/gpt-oss-120b` — Higher Accuracy
- `qwen/qwen3.8-27b` — Qwen 3.8 27B

</details>

<details>
<summary><b>🚀 Installation in Chrome</b></summary>

<br />

1. Clone or download this repository.
2. Open Chrome and navigate to `chrome://extensions/`.
3. Enable **Developer mode** using the toggle in the top-right corner.
4. Click **Load unpacked** and select the cloned repository folder (`Coursera-Automation`).
5. Pin **Coursera Quiz Solver** from the Chrome toolbar puzzle icon.

</details>

<details>
<summary><b>⚡ Usage Guide</b></summary>

<br />

1. Open any Coursera quiz page (`https://*.coursera.org/*`).
2. Click the **Coursera Quiz Solver** icon in your toolbar.
3. Choose **Gemini** or **Groq** using the segmented provider switcher, select a model, and verify your API key with **Test**.
4. Click **Solve This Quiz** — the extension reads the questions, queries the AI, fills in the answers, and displays a glassmorphic toast notification so you can review before submitting.

</details>

<details>
<summary><b>🛠️ Troubleshooting</b></summary>

<br />

- **"Open a Coursera quiz page first."** — Make sure the active tab URL is on `coursera.org` and the quiz questions are visible on screen.
- **API Key Errors** — Open **Full Settings** from the popup footer, verify your `AIza...` / `AQ....` (Gemini) or `gsk_...` (Groq) key, and click **Test**.
- **Rate Limits** — Add a **Backup Gemini Key** in the popup or options page for automatic failover.

</details>

---

## 👤 Author & License

- **Author:** **Om Patil** ([@ompatil0007](https://github.com/ompatil0007))
- **License:** [MIT License](LICENSE)

<div align="center">
  <img src="https://capsule-render.vercel.app/api?type=waving&color=0:4f46e5,50:7c3aed,100:0ea5e9&height=90&section=footer" width="100%" alt="Footer Wave" />
</div>
