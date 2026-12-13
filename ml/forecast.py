"""
Прогноз вібрації насоса й часу до аварійного порогу (КП 6, крок 6) — перевірка методу на наборі даних.

Модель (лінійна регресія з фізичною ознакою):
    вібрація = a + b · (n / n₀)² + c · t
- (n / n₀)² — вібрація росте з квадратом обертів (добові коливання навантаження);
- c · t — повільний тренд зносу підшипника, який і треба спрогнозувати.
Прогноз будується для вібрації, приведеної до номінальних обертів (n = n₀, найгірший випадок):
    v₀(t) = a + b + c · t
Час до аварійного порогу 7,1 мм/с: t* = (7,1 − a − b) / c, якщо тренд зростає (c > 0).

Ту саму регресію рахує API історії в реальному часі (src/history-api/forecast.ts).

Запуск: python ml/forecast.py
"""

from __future__ import annotations  # запис «X | None» у підказках типів для Python 3.9

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd

from plot_style import COLORS, REPORTS, save

DATASET = "ml/data/dataset.csv"
NOMINAL_SPEED = 2900
CRITICAL = 7.1
BUCKET_S = 10           # усереднення по 10 с, як у API історії
FIT_MINUTES = 20        # вікно для навчання регресії (≈ доба навантаження в симуляції — 24 хв)
HORIZON_MINUTES = 10    # горизонт прогнозу для перевірки
Z95 = 1.96


MAINTENANCE_MINUTES = 48  # планова заміна підшипника в генераторі набору даних
TRIM_SIGMAS = 3          # стійка регресія: точки з залишком > 3 стійких СКВ (аномалії) відкидаються


def ols(X: np.ndarray, y: np.ndarray) -> dict:
    coef, *_ = np.linalg.lstsq(X, y, rcond=None)
    residuals = y - X @ coef
    sigma2 = residuals @ residuals / (len(y) - 3)
    return {"coef": coef, "cov": sigma2 * np.linalg.inv(X.T @ X), "sigma": np.sqrt(sigma2), "residuals": residuals}


def fit(minutes: np.ndarray, vibration: np.ndarray, load: np.ndarray) -> dict:
    """
    МНК для vibration = a + b·load + c·t. Мітки аномалій не використовуються: точки, чий залишок
    відходить від медіани більше ніж на 3 стійких СКВ (1,4826·MAD), відкидаються, і МНК повторюється (двічі).
    MAD, на відміну від звичайного СКВ, не «роздувається» самими стрибками вібрації під час аномалій.
    """
    X = np.column_stack([np.ones_like(minutes), load, minutes])
    keep = np.ones(len(vibration), dtype=bool)
    for _ in range(2):
        model = ols(X[keep], vibration[keep])
        residuals = vibration - X @ model["coef"]
        deviation = np.abs(residuals - np.median(residuals[keep]))
        robust_sigma = 1.4826 * np.median(deviation[keep])
        keep = deviation <= TRIM_SIGMAS * max(robust_sigma, 1e-6)
    return {**ols(X[keep], vibration[keep]), "keep": keep}


def predict(model: dict, minutes: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Прогноз вібрації за номінальних обертів і половина ширини 95 % інтервалу прогнозу."""
    X0 = np.column_stack([np.ones_like(minutes), np.ones_like(minutes), minutes])
    mean = X0 @ model["coef"]
    variance = model["sigma"] ** 2 + np.einsum("ij,jk,ik->i", X0, model["cov"], X0)
    return mean, Z95 * np.sqrt(variance)


def time_to_critical(model: dict, now: float) -> tuple[float, float, float] | None:
    """Хвилин до порогу: оцінка та межі за 95 % інтервалом нахилу; None — тренду зростання немає."""
    a, b, c = model["coef"]
    se_c = np.sqrt(model["cov"][2, 2])
    remaining = CRITICAL - a - b
    at = lambda slope: max(remaining / slope - now, 0.0) if slope > 0 else np.inf
    if c <= 0:
        return None
    return at(c), at(c + Z95 * se_c), at(c - Z95 * se_c)


# ---------- Дані: кадри, коли насос 1 працює, усереднені по 10 с (як у API історії) ----------

raw = pd.read_csv(DATASET)
raw["minute"] = np.arange(len(raw)) / 60  # 1 кадр = 1 с реального часу
raw["bucket"] = np.arange(len(raw)) // BUCKET_S
raw["normal"] = raw["label"] == "normal"
data = raw[raw["pump1.speed"] > 0].groupby("bucket").agg(
    minute=("minute", "mean"),
    vibration=("pump1.vibration", "mean"),
    speed=("pump1.speed", "mean"),
    normal=("normal", "all"),  # лише для оцінювання прогнозу, не для навчання
)
data["load"] = (data["speed"] / NOMINAL_SPEED) ** 2

# ---------- Перевірка прогнозу на ковзних вікнах ----------

rows = []
for now in np.arange(FIT_MINUTES, data["minute"].max() - HORIZON_MINUTES, 1):
    window = data[(data["minute"] > now - FIT_MINUTES) & (data["minute"] <= now)]
    # Перевіряємо прогноз лише на нормальних точках (аномалії прогнозувати не має сенсу)
    future = data[(data["minute"] > now) & (data["minute"] <= now + HORIZON_MINUTES) & data["normal"]]
    if len(window) < 100 or len(future) < 20:
        continue
    # Планова заміна підшипника в наборі даних — раз на 48 хв (2 симульовані доби): знос скидається.
    # Вікна, що її перетинають, не перевіряємо (у реальній експлуатації прогноз після заміни починається заново)
    if any(now - FIT_MINUTES <= k * MAINTENANCE_MINUTES <= now + HORIZON_MINUTES + 5
           for k in range(1, int(data["minute"].max() // MAINTENANCE_MINUTES) + 1)):
        continue
    model = fit(window["minute"].to_numpy(), window["vibration"].to_numpy(), window["load"].to_numpy())
    a, b, c = model["coef"]
    # Факт: вібрація майбутніх кадрів, приведена до номінальних обертів тим самим коефіцієнтом b
    actual = future["vibration"].to_numpy() + b * (1 - future["load"].to_numpy())
    forecast, half_width = predict(model, future["minute"].to_numpy())
    # Базовий рівень: поточне значення без тренду (вібрація «залишиться як є»)
    naive = predict(model, np.array([now]))[0][0]
    rows.append({
        "mae": np.abs(actual - forecast).mean(),
        "mae_naive": np.abs(actual - naive).mean(),
        "coverage": (np.abs(actual - forecast) <= half_width).mean(),
        "trend_per_hour": c * 60,
        "now": now,
    })

results = pd.DataFrame(rows)
print(f"\nПеревірено вікон: {len(results)} (навчання {FIT_MINUTES} хв, горизонт {HORIZON_MINUTES} хв)")
print(f"MAE прогнозу:                {results['mae'].mean():.3f} мм/с")
print(f"MAE наївного прогнозу:       {results['mae_naive'].mean():.3f} мм/с (останнє значення без тренду)")
print(f"Покриття 95 % інтервалу:     {results['coverage'].mean() * 100:.1f} %")
print(f"Оцінений тренд зносу:        {results['trend_per_hour'].median():.2f} мм/с за годину "
      f"(у емуляторі закладено 3,00)")

# ---------- Ілюстрація: одне вікно з прогнозом до порогу ----------

# Вікно з перевірених (без заміни підшипника), у якому були відкинуті аномальні точки
mid = results["now"].iloc[len(results) // 2]
example = data[(data["minute"] > mid - FIT_MINUTES) & (data["minute"] <= mid)]
model = fit(example["minute"].to_numpy(), example["vibration"].to_numpy(), example["load"].to_numpy())
example = example[model["keep"]]
now = example["minute"].iloc[-1]
ttc = time_to_critical(model, now)
end = now + (min(ttc[0], 180) if ttc else 60) * 1.1
future_minutes = np.linspace(now, end, 200)
forecast, half_width = predict(model, future_minutes)
a, b, c = model["coef"]
normalized = example["vibration"] + b * (1 - example["load"])

fig, ax = plt.subplots(figsize=(10, 4))
t0 = now
ax.scatter(example["minute"] - t0, example["vibration"], color="#9aa5b1", s=4, label="вібрація (фактичні оберти)")
ax.scatter(example["minute"] - t0, normalized, color=COLORS[0], s=6, label="приведена до номінальних обертів")
ax.plot(future_minutes - t0, forecast, color=COLORS[1], linewidth=2, label="прогноз")
ax.fill_between(future_minutes - t0, forecast - half_width, forecast + half_width, color=COLORS[1], alpha=0.2, linewidth=0, label="95 % інтервал")
ax.axhline(CRITICAL, color="#ec4647", linestyle="--", linewidth=1.5, label="аварійний поріг 7,1 мм/с")
ax.axvline(0, color="#52606d", linewidth=0.8)
if ttc:
    ax.set_title(f"Прогноз вібрації насоса 1: поріг буде досягнуто через ≈{ttc[0]:.0f} хв (95 %: {ttc[1]:.0f}–{ttc[2]:.0f} хв)")
ax.set_xlabel("Час відносно моменту прогнозу, хв (реального часу)")
ax.set_ylabel("Вібрація, мм/с")
ax.legend(frameon=False, fontsize=8, loc="center left", bbox_to_anchor=(0.01, 0.6))
save(fig, "10_forecast.png")
