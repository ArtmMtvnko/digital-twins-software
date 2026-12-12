"""
Навчання та порівняння моделей виявлення аномалій (КП 6, кроки 3–4).

Запуск (з кореня проєкту, з активованим ml/.venv):
    python ml/train.py

1. Ознаки ковзних вікон, поділ за часом: 70 % навчання, 30 % тест.
2. Isolation Forest навчається без учителя на всіх навчальних вікнах (аномалії серед них не позначені),
   One-Class SVM — лише на нормальних вікнах (виявлення новизни).
3. Поріг кожної моделі підбирається за максимумом F1 на валідаційній частині — останніх 20 %
   навчального періоду (модель на ній не навчається). Тестова вибірка в підборі не бере участі.
4. Порівняння на тесті: precision, recall, F1, PR-AUC, повнота за типами, затримка виявлення.
5. Краща модель зберігається в ml/model.json для оцінювання в реальному часі (сервіс синхронізації).
"""

import json
import time
from pathlib import Path

import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest
from sklearn.metrics import average_precision_score, f1_score, precision_recall_curve, precision_score, recall_score
from sklearn.preprocessing import StandardScaler
from sklearn.svm import OneClassSVM

from plot_style import COLORS, LABEL_ORDER, LABEL_TITLES, REPORTS, save
from features import FEATURES, WINDOW, is_anomaly, load_frames, split_by_time, window_features

SEED = 42
# Подія «аномалія» формується, лише якщо поріг перевищено в CONFIRM_WINDOWS вікнах поспіль
# (відсіює поодинокі хибні спрацювання ціною затримки на CONFIRM_WINDOWS-1 с)
CONFIRM_WINDOWS = 3
VALIDATION_SHARE = 0.2
OCSVM_TRAIN_SIZE = 10_000
MODEL_FILE = Path("ml/model.json")

windows = window_features(load_frames())
train_all, test = split_by_time(windows)
train, validation = split_by_time(train_all, 1 - VALIDATION_SHARE)

normal = train[train["label"] == "normal"]
scaler = StandardScaler().fit(normal[FEATURES])
X_train = scaler.transform(train[FEATURES])
X_normal = scaler.transform(normal[FEATURES])
X_validation = scaler.transform(validation[FEATURES])
X_test = scaler.transform(test[FEATURES])
y_validation = is_anomaly(validation["label"])
y_test = is_anomaly(test["label"])

print(f"\nВікон: навчання {len(train)} (з них норми {len(normal)}), валідація {len(validation)}, тест {len(test)}")
print(f"Частка аномальних вікон у тесті: {y_test.mean() * 100:.1f} %")

# ---------- Моделі ----------

rng = np.random.default_rng(SEED)
ocsvm_sample = X_normal[rng.choice(len(X_normal), size=min(OCSVM_TRAIN_SIZE, len(X_normal)), replace=False)]

models = {
    "Isolation Forest": IsolationForest(n_estimators=100, max_samples=256, random_state=SEED),
    "One-Class SVM": OneClassSVM(kernel="rbf", gamma="scale", nu=0.01),
}
train_data = {"Isolation Forest": X_train, "One-Class SVM": ocsvm_sample}


def anomaly_score(model, X: np.ndarray) -> np.ndarray:
    """Чим більше, тим аномальніше (sklearn повертає навпаки)."""
    return -model.score_samples(X)


def best_threshold(y: np.ndarray, score: np.ndarray) -> float:
    """Поріг з максимальним F1 (на валідаційній вибірці)."""
    precision, recall, thresholds = precision_recall_curve(y, score)
    f1 = 2 * precision * recall / np.maximum(precision + recall, 1e-12)
    return float(thresholds[np.argmax(f1[:-1])])


def confirm(predicted: np.ndarray, k: int = CONFIRM_WINDOWS) -> np.ndarray:
    """Спрацювання лише якщо k останніх вікон поспіль перевищили поріг."""
    return pd.Series(predicted).rolling(k, min_periods=k).min().fillna(0).to_numpy().astype(int)


def false_alarm_events(predicted: np.ndarray, normal_mask: np.ndarray) -> int:
    false_positive = pd.Series((predicted == 1) & normal_mask).astype(int)
    return int((false_positive.diff().fillna(false_positive) == 1).sum())


def rule_baseline(data: pd.DataFrame) -> np.ndarray:
    """Порогові правила з роботи 3: вібрація, аварія насоса, сухий хід."""
    return ((data["vib_mean"] > 4.5) | (data["faults_max"] > 0) | (data["dry_run_max"] > 0)).to_numpy().astype(int)


def detection_delays(labels: pd.Series, predicted: np.ndarray) -> list[float]:
    """Затримка від першого аномального кадру епізоду до першого спрацювання, с (епізоди без спрацювання пропущено)."""
    episode = (labels != labels.shift()).cumsum()
    delays = []
    for _, block in labels[labels != "normal"].groupby(episode):
        hits = np.flatnonzero(predicted[block.index])
        if len(hits) > 0:
            delays.append(float(hits[0]))
    return delays


def episodes_detected(labels: pd.Series, predicted: np.ndarray) -> pd.Series:
    """Частка епізодів кожного типу, у яких було хоча б одне спрацювання."""
    episode = (labels != labels.shift()).cumsum()
    rows = []
    for _, block in labels[labels != "normal"].groupby(episode):
        rows.append((block.iloc[0], predicted[block.index].any()))
    return pd.DataFrame(rows, columns=["label", "hit"]).groupby("label")["hit"].mean()


results = {}
scores = {}
for name, model in models.items():
    started = time.perf_counter()
    model.fit(train_data[name])
    fit_s = time.perf_counter() - started

    threshold = best_threshold(y_validation, anomaly_score(model, X_validation))
    started = time.perf_counter()
    score = anomaly_score(model, X_test)
    predict_us = (time.perf_counter() - started) / len(X_test) * 1e6
    predicted = (score > threshold).astype(int)

    scores[name] = score
    results[name] = {"threshold": threshold, "predicted": predicted, "fit_s": fit_s, "predict_us": predict_us,
                     "ap": average_precision_score(y_test, score)}

best_model = max(models, key=lambda name: f1_score(y_test, results[name]["predicted"]))
results[f"{best_model} + {CONFIRM_WINDOWS} вікна поспіль"] = {
    **results[best_model], "predicted": confirm(results[best_model]["predicted"]), "ap": np.nan,
}
results["Порогові правила"] = {"predicted": rule_baseline(test), "fit_s": 0.0, "predict_us": 0.0, "ap": np.nan}

# ---------- Метрики ----------

test_days = len(test) / 1440
normal_mask = y_test == 0
rows = []
for name, result in results.items():
    predicted = result["predicted"]
    delays = detection_delays(test["frame_label"], predicted)
    rows.append({
        "Модель": name,
        "Precision": precision_score(y_test, predicted),
        "Recall": recall_score(y_test, predicted),
        "F1": f1_score(y_test, predicted),
        "PR-AUC": result["ap"],
        # Хибна тривога — безперервна серія спрацювань на нормальних вікнах (одна подія для оператора)
        "Хибних тривог / добу": false_alarm_events(predicted, normal_mask) / test_days,
        "Затримка, с (медіана)": np.median(delays) if delays else np.nan,
        "Навчання, с": result["fit_s"],
        "Оцінка вікна, мкс": result["predict_us"],
    })
metrics = pd.DataFrame(rows).set_index("Модель")
print("\n=== Порівняння моделей на тестовій вибірці ===")
print(metrics.round(3).to_string())

# Повнота за типами аномалій: частка вікон і частка епізодів, які модель помітила
by_type = pd.DataFrame({
    name: pd.Series(result["predicted"]).groupby(test["label"]).mean()
    for name, result in results.items()
}).drop(index="normal").reindex(LABEL_ORDER)
episodes = pd.DataFrame({
    name: episodes_detected(test["frame_label"], result["predicted"]) for name, result in results.items()
}).reindex(LABEL_ORDER)
print("\n=== Recall за типами аномалій (частка вікон) ===")
print(by_type.rename(index=LABEL_TITLES).round(2).to_string())
print("\n=== Виявлено епізодів (хоча б одне спрацювання) ===")
print(episodes.rename(index=LABEL_TITLES).round(2).to_string())

# ---------- Графіки ----------

model_names = list(models)

# 1. Precision-Recall
fig, ax = plt.subplots(figsize=(5.5, 4.5))
for color, name in zip(COLORS, model_names):
    precision, recall, _ = precision_recall_curve(y_test, scores[name])
    ax.plot(recall, precision, color=color, linewidth=2, label=f"{name} (PR-AUC {results[name]['ap']:.3f})")
    p, r = metrics.loc[name, "Precision"], metrics.loc[name, "Recall"]
    ax.scatter([r], [p], color=color, s=40, zorder=3)
rules = metrics.loc["Порогові правила"]
ax.scatter([rules["Recall"]], [rules["Precision"]], color="#52606d", marker="s", s=40, label="Порогові правила", zorder=3)
ax.set_xlabel("Recall")
ax.set_ylabel("Precision")
ax.set_xlim(0, 1.02)
ax.set_ylim(0, 1.02)
ax.legend(frameon=False, fontsize=8, loc="lower left")
ax.set_title("Криві precision–recall (точка — обраний поріг)")
save(fig, "07_pr_curves.png")

# 2. Recall за типами
fig, ax = plt.subplots(figsize=(10, 4))
width = 0.27
x = np.arange(len(LABEL_ORDER))
shown = [*model_names, "Порогові правила"]
for i, (name, color) in enumerate(zip(shown, [COLORS[0], COLORS[1], "#9aa5b1"])):
    ax.bar(x + (i - 1) * width, by_type[name], width=width - 0.03, color=color, label=name)
ax.set_xticks(x, [LABEL_TITLES[label] for label in LABEL_ORDER], rotation=20, ha="right")
ax.set_ylabel("Recall (частка вікон)")
ax.set_ylim(0, 1.05)
ax.legend(frameon=False, ncol=3, loc="upper center", bbox_to_anchor=(0.5, 1.15))
ax.set_title("Повнота виявлення за типами аномалій", pad=28)
save(fig, "08_recall_by_type.png")

# 3. Розподіл оцінок аномальності кращої моделі
best = metrics.loc[model_names, "F1"].idxmax()
fig, ax = plt.subplots(figsize=(7, 3.5))
bins = np.histogram_bin_edges(scores[best], bins=80)
ax.hist(scores[best][y_test == 0], bins=bins, color=COLORS[0], alpha=0.7, label="норма")
ax.hist(scores[best][y_test == 1], bins=bins, color=COLORS[1], alpha=0.7, label="аномалія")
ax.axvline(results[best]["threshold"], color="#ec4647", linestyle="--", linewidth=1.5, label="поріг")
ax.set_yscale("log")
ax.set_xlabel("Оцінка аномальності")
ax.set_ylabel("Кількість вікон (лог. шкала)")
ax.legend(frameon=False)
ax.set_title(f"{best}: розподіл оцінок на тестовій вибірці")
save(fig, "09_score_distribution.png")

print(f"\nКраща модель за F1: {best}")

# ---------- Експорт моделі для TypeScript ----------


def export_isolation_forest(model: IsolationForest) -> dict:
    trees = []
    for estimator, features in zip(model.estimators_, model.estimators_features_):
        tree = estimator.tree_
        trees.append({
            "feature": [int(features[f]) if f >= 0 else -1 for f in tree.feature],
            "threshold": [round(float(t), 6) for t in tree.threshold],
            "left": tree.children_left.tolist(),
            "right": tree.children_right.tolist(),
            "samples": tree.n_node_samples.tolist(),
        })
    return {"type": "isolation-forest", "maxSamples": int(model.max_samples_), "trees": trees}


def export_ocsvm(model: OneClassSVM) -> dict:
    return {
        "type": "one-class-svm",
        "gamma": float(model._gamma),
        "supportVectors": np.round(model.support_vectors_, 6).tolist(),
        "dualCoef": np.round(model.dual_coef_[0], 8).tolist(),
    }


exported = export_isolation_forest(models[best]) if best == "Isolation Forest" else export_ocsvm(models[best])
# Контрольні приклади: TypeScript-реалізація має дати ті самі оцінки
check_rows = np.linspace(0, len(X_test) - 1, 20).astype(int)
model_json = {
    "name": best,
    "window": WINDOW,
    "features": FEATURES,
    "scaler": {"mean": scaler.mean_.round(8).tolist(), "scale": scaler.scale_.round(8).tolist()},
    "threshold": round(results[best]["threshold"], 8),
    "confirmWindows": CONFIRM_WINDOWS,
    "model": exported,
    "check": [
        {"features": test.loc[i, FEATURES].astype(float).round(8).tolist(), "score": round(float(scores[best][i]), 8)}
        for i in check_rows
    ],
}
MODEL_FILE.write_text(json.dumps(model_json, ensure_ascii=False))
print(f"Модель збережено: {MODEL_FILE} ({MODEL_FILE.stat().st_size / 1024:.0f} КБ)")

metrics.round(3).to_csv(REPORTS / "metrics.csv")
by_type.round(3).to_csv(REPORTS / "recall_by_type.csv")
