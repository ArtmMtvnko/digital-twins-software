"""
Розвідувальний аналіз набору даних (КП 6, крок 2).

Запуск (з кореня проєкту, з активованим ml/.venv):
    python ml/eda.py

Будує графіки в ml/reports/ і друкує статистику для звіту.
Якщо задано DATABASE_URL, додатково порівнює синтетичні дані з реальною телеметрією з TimescaleDB.
"""

import os
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from features import FEATURES, load_frames, window_features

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
    "grid.color": "#e4e7eb",
    "grid.linewidth": 0.6,
})


def save(fig: plt.Figure, name: str) -> None:
    fig.tight_layout()
    fig.savefig(REPORTS / name)
    plt.close(fig)
    print(f"  → {REPORTS / name}")


frames = load_frames()
normal = frames[frames["label"] == "normal"]
running = normal[normal["speed"] > 0]

# ---------- Загальні відомості ----------

print("\n=== Набір даних ===")
print(f"Кадрів: {len(frames)}, симульованих діб: {len(frames) / 1440:.0f}")
counts = frames["label"].value_counts()
episodes = (frames["label"] != frames["label"].shift()).groupby(frames["label"]).sum()
summary = pd.DataFrame({"кадрів": counts, "епізодів": episodes, "частка, %": (counts / len(frames) * 100).round(1)})
summary.index = [LABEL_TITLES.get(label, label) for label in summary.index]
print(summary.to_string())

print("\n=== Статистика сигналів у нормі (насос працює) ===")
print(running[list(SIGNALS)].describe().T[["mean", "std", "min", "50%", "max"]].round(2).to_string())

# ---------- 1. Розподіли ----------

fig, axes = plt.subplots(2, 4, figsize=(12, 5))
for ax, (column, title) in zip(axes.flat, SIGNALS.items()):
    ax.hist(running[column], bins=50, color=COLORS[0])
    ax.set_title(title)
    ax.set_yticks([])
axes.flat[-1].axis("off")
fig.suptitle("Розподіли сигналів у нормальному режимі (насос працює)")
save(fig, "01_distributions.png")

# ---------- 2. Кореляції ----------

corr = running[list(SIGNALS)].corr()
fig, ax = plt.subplots(figsize=(6.5, 5.5))
image = ax.imshow(corr, cmap="RdBu_r", vmin=-1, vmax=1)
names = [title.split(",")[0] for title in SIGNALS.values()]
ax.set_xticks(range(len(names)), names, rotation=45, ha="right")
ax.set_yticks(range(len(names)), names)
ax.grid(False)
for i in range(len(names)):
    for j in range(len(names)):
        value = corr.iloc[i, j]
        ax.text(j, i, f"{value:.2f}", ha="center", va="center", fontsize=8, color="white" if abs(value) > 0.6 else "black")
fig.colorbar(image, ax=ax, shrink=0.8)
ax.set_title("Кореляції між сигналами (норма)")
save(fig, "02_correlation.png")

print("\n=== Найсильніші кореляції ===")
pairs = corr.where(np.triu(np.ones(corr.shape, dtype=bool), k=1)).stack().sort_values(key=abs, ascending=False)
print(pairs.head(6).round(2).to_string())

# ---------- 3. Добова сезонність ----------

hourly = normal.assign(hour=normal["sim_hour"].astype(int)).groupby("hour")
fig, axes = plt.subplots(1, 3, figsize=(12, 3.2))
for ax, column in zip(axes, ["flow", "p_in", "power"]):
    q = hourly[column].quantile([0.25, 0.5, 0.75]).unstack()
    ax.fill_between(q.index, q[0.25], q[0.75], color=COLORS[0], alpha=0.25, linewidth=0)
    ax.plot(q.index, q[0.5], color=COLORS[0], linewidth=2)
    ax.set_title(SIGNALS[column])
    ax.set_xlabel("Година доби")
    ax.set_xticks(range(0, 25, 3))
fig.suptitle("Добовий профіль (медіана й міжквартильний розмах)")
save(fig, "03_daily_profile.png")

# ---------- 4. Фрагмент часового ряду з аномаліями ----------

start = 2 * 1440
part = frames.iloc[start : start + 2 * 1440].reset_index(drop=True)
fig, axes = plt.subplots(4, 1, figsize=(12, 7), sharex=True)
for ax, column in zip(axes, ["flow", "sp_err", "vib", "p_in"]):
    ax.plot(part.index / 60, part[column], color=COLORS[0], linewidth=0.8)
    ax.set_ylabel(SIGNALS[column], fontsize=8)
    # Епізоди аномалій — кольорові смуги
    episode = (part["label"] != part["label"].shift()).cumsum()
    for _, block in part[part["label"] != "normal"].groupby(episode):
        label = block["label"].iloc[0]
        ax.axvspan(block.index[0] / 60, block.index[-1] / 60, color=LABEL_COLORS[label], alpha=0.25, linewidth=0)
axes[-1].set_xlabel("Симульований час, год")
shown = [label for label in LABEL_ORDER if label in set(part["label"])]
handles = [plt.Rectangle((0, 0), 1, 1, color=LABEL_COLORS[label], alpha=0.4) for label in shown]
fig.suptitle("Фрагмент набору даних (2 доби) з позначеними аномаліями", y=0.99)
fig.legend(handles, [LABEL_TITLES[label] for label in shown], loc="upper center", bbox_to_anchor=(0.5, 0.955), ncol=len(shown), frameon=False)
fig.tight_layout(rect=(0, 0, 1, 0.92))
fig.savefig(REPORTS / "04_timeline.png")
plt.close(fig)
print(f"  → {REPORTS / '04_timeline.png'}")

# ---------- 5. Ознаки вікон за типами аномалій ----------

windows = window_features(frames)
shown_features = ["p_in_mean", "sp_err_mean", "sp_err_std", "flow_unchanged", "vib_mean", "faults_max"]
labels = ["normal", *LABEL_ORDER]
fig, axes = plt.subplots(2, 3, figsize=(12, 6))
for ax, feature in zip(axes.flat, shown_features):
    data = [windows.loc[windows["label"] == label, feature] for label in labels]
    box = ax.boxplot(data, patch_artist=True, showfliers=False, widths=0.6)
    for patch, label in zip(box["boxes"], labels):
        patch.set_facecolor(LABEL_COLORS.get(label, NORMAL_COLOR))
        patch.set_alpha(0.7)
    ax.set_xticks(range(1, len(labels) + 1), [LABEL_TITLES[label] for label in labels], rotation=45, ha="right", fontsize=7)
    ax.set_title(feature)
fig.suptitle(f"Ознаки ковзного вікна ({len(FEATURES)} ознак, вікно 30 кадрів) за типами станів")
save(fig, "05_features_by_label.png")

print("\n=== Середні значення ознак за типами ===")
print(windows.groupby("label")[shown_features].mean().round(2).rename(index=LABEL_TITLES).to_string())

# ---------- 6. Порівняння з реальною телеметрією (необов’язково) ----------

database_url = os.environ.get("DATABASE_URL")
if database_url:
    import psycopg

    print("\n=== Порівняння з реальною телеметрією з TimescaleDB ===")
    query = """
        SELECT time_bucket('1 second', time) AS second, sensor_id, avg(value_number) AS value
        FROM telemetry
        WHERE sensor_id IN ('inlet.pressure', 'outlet.pressure', 'outlet.flow', 'pump1.vibration', 'pump1.power')
          AND value_number IS NOT NULL AND seq < 1000000
        GROUP BY second, sensor_id
    """
    with psycopg.connect(database_url) as connection:
        real = pd.DataFrame(connection.execute(query).fetchall(), columns=["second", "sensor_id", "value"])
    real = real.pivot(index="second", columns="sensor_id", values="value").dropna()
    real = real[real["pump1.power"] > 0]  # лише коли працює насос 1, як і синтетичні дані нижче
    synthetic = pd.read_csv("ml/data/dataset.csv")
    synthetic = synthetic[(synthetic["label"] == "normal") & (synthetic["pump1.power"] > 0)]
    print(f"Реальних секунд: {len(real)}")

    columns = ["inlet.pressure", "outlet.pressure", "outlet.flow", "pump1.vibration"]
    fig, axes = plt.subplots(1, 4, figsize=(12, 3))
    for ax, column in zip(axes, columns):
        bins = np.histogram_bin_edges(pd.concat([real[column], synthetic[column]]), bins=40)
        ax.hist(synthetic[column], bins=bins, density=True, color=COLORS[0], alpha=0.6, label="синтетичні")
        ax.hist(real[column], bins=bins, density=True, color=COLORS[1], alpha=0.6, label="реальні (TimescaleDB)")
        ax.set_title(column)
        ax.set_yticks([])
    axes[0].legend(frameon=False, fontsize=8)
    fig.suptitle("Синтетичні та реальні дані (норма, насос 1 працює)")
    save(fig, "06_real_vs_synthetic.png")

    comparison = pd.DataFrame({
        "синтетичні: середнє": synthetic[columns].mean(),
        "реальні: середнє": real[columns].mean(),
        "синтетичні: СКВ": synthetic[columns].std(),
        "реальні: СКВ": real[columns].std(),
    }).round(2)
    print(comparison.to_string())
else:
    print("\n(DATABASE_URL не задано — порівняння з реальною телеметрією пропущено)")
