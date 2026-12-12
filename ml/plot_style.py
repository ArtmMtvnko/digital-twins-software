"""Спільні налаштування графіків для звіту (eda.py, train.py)."""

from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt

REPORTS = Path("ml/reports")
REPORTS.mkdir(parents=True, exist_ok=True)

# Категоріальні кольори у фіксованому порядку
COLORS = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"]
NORMAL_COLOR = "#9aa5b1"
LABEL_ORDER = ["fault", "dryrun", "leak", "vibration", "bearing", "spikes", "drift", "stuck"]
LABEL_TITLES = {
    "normal": "норма",
    "fault": "аварія насоса",
    "dryrun": "сухий хід",
    "leak": "витік",
    "vibration": "підвищена вібрація",
    "bearing": "критична вібрація",
    "spikes": "стрибки датчика",
    "drift": "дрейф датчика",
    "stuck": "зависання датчика",
}
LABEL_COLORS = dict(zip(LABEL_ORDER, COLORS))

SIGNALS = {
    "p_in": "Тиск на вході, бар",
    "sp_err": "Відхилення тиску від уставки, бар",
    "flow": "Витрата, м³/год",
    "speed": "Оберти, об/хв",
    "power": "Потужність, кВт",
    "vib": "Вібрація, мм/с",
    "temp": "Температура підшипника, °C",
}

plt.rcParams.update({
    "figure.dpi": 120,
    "font.size": 9,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.grid": True,
    "axes.axisbelow": True,
    "grid.color": "#e4e7eb",
    "grid.linewidth": 0.6,
})


def save(fig: plt.Figure, name: str) -> None:
    fig.tight_layout()
    fig.savefig(REPORTS / name)
    plt.close(fig)
    print(f"  → {REPORTS / name}")


