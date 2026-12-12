"""
Підготовка ознак для виявлення аномалій (КП 6).

Вхід — кадри 1 Гц (ml/data/dataset.csv), вихід — ознаки ковзних вікон.
Ці самі ознаки рахує сервіс синхронізації в реальному часі (src/ml/features.ts),
тому будь-яка зміна тут має бути повторена й там.
"""

import numpy as np
import pandas as pd

DATASET = "ml/data/dataset.csv"

# Довжина ковзного вікна, кадрів (1 кадр = 1 с реального часу)
WINDOW = 30

# Ознаки вікна, на яких навчається модель
FEATURES = [
    "p_in_mean",        # тиск на вході: сухий хід
    "sp_err_mean",      # відхилення тиску на виході від уставки: дрейф датчика
    "sp_err_std",       # розкид тиску на виході: стрибки датчика
    "flow_mean",        # витрата
    "flow_std",
    "flow_unchanged",   # частка кадрів, у яких витрата не змінилась: зависання витратоміра
    "speed_mean",       # сумарні оберти насосів
    "power_mean",       # сумарна потужність
    "vib_mean",         # вібрація насосів
    "vib_std",
    "temp_mean",        # температура підшипника (максимальна з двох насосів)
    "faults_max",       # кількість насосів в аварії
    "dry_run_max",      # спрацювання захисту від сухого ходу
    "is_night",         # нічний режим (інша уставка й мале споживання: важливо для витоку)
]


def load_frames(path: str = DATASET) -> pd.DataFrame:
    """Кадри з CSV + похідні величини одного кадру."""
    frames = pd.read_csv(path, parse_dates=["time"])
    return add_frame_values(frames)


def add_frame_values(frames: pd.DataFrame) -> pd.DataFrame:
    """Величини одного кадру, з яких далі рахуються ознаки вікна."""
    f = frames
    out = pd.DataFrame(index=f.index)
    out["p_in"] = f["inlet.pressure"]
    out["sp_err"] = f["outlet.pressure"] - f["cabinet.setpoint"]
    out["flow"] = f["outlet.flow"]
    # Працює зазвичай один насос, тож сума = показник того, що працює
    out["speed"] = f["pump1.speed"] + f["pump2.speed"]
    out["power"] = f["pump1.power"] + f["pump2.power"]
    out["vib"] = f["pump1.vibration"] + f["pump2.vibration"]
    out["temp"] = f[["pump1.bearing_temperature", "pump2.bearing_temperature"]].max(axis=1)
    out["faults"] = (f["pump1.state"] == "fault").astype(int) + (f["pump2.state"] == "fault").astype(int)
    out["dry_run"] = f["inlet.dry_run"]
    out["is_night"] = (f["cabinet.mode"] == "night").astype(int)
    # Службові колонки
    for column in ["time", "sim_hour", "label"]:
        if column in f:
            out[column] = f[column]
    return out


def window_features(values: pd.DataFrame, window: int = WINDOW) -> pd.DataFrame:
    """
    Ознаки ковзного вікна, що закінчується на кожному кадрі.
    Перші window-1 кадрів не мають повного вікна й відкидаються.
    """
    roll = values.rolling(window)
    unchanged = (values["flow"].diff() == 0).astype(float)

    features = pd.DataFrame(
        {
            "p_in_mean": roll["p_in"].mean(),
            "sp_err_mean": roll["sp_err"].mean(),
            "sp_err_std": roll["sp_err"].std(ddof=0),
            "flow_mean": roll["flow"].mean(),
            "flow_std": roll["flow"].std(ddof=0),
            "flow_unchanged": unchanged.rolling(window).mean(),
            "speed_mean": roll["speed"].mean(),
            "power_mean": roll["power"].mean(),
            "vib_mean": roll["vib"].mean(),
            "vib_std": roll["vib"].std(ddof=0),
            "temp_mean": roll["temp"].mean(),
            "faults_max": roll["faults"].max(),
            "dry_run_max": roll["dry_run"].max(),
            "is_night": values["is_night"],
        }
    )
    for column in ["time", "sim_hour"]:
        if column in values:
            features[column] = values[column]
    if "label" in values:
        # Мітка вікна: тип аномалії, якщо у вікно потрапив хоч один аномальний кадр
        # (ознаки вікна «пам’ятають» аномалію ще window-1 кадрів після її завершення)
        labels = values["label"]
        features["label"] = labels.where(labels != "normal").ffill(limit=window - 1).fillna("normal")
        features["frame_label"] = labels
    return features.iloc[window - 1 :].reset_index(drop=True)


def split_by_time(data: pd.DataFrame, train_share: float = 0.7) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Перші 70 % часу — навчання, решта — тест (без перемішування, щоб уникнути витоку)."""
    cut = int(len(data) * train_share)
    return data.iloc[:cut].reset_index(drop=True), data.iloc[cut:].reset_index(drop=True)


def is_anomaly(labels: pd.Series) -> np.ndarray:
    return (labels != "normal").to_numpy().astype(int)
