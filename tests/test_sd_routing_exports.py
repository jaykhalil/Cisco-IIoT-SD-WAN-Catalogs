"""Validate catalog versions and contents without extracting or executing them."""

import json
from pathlib import Path, PurePosixPath
import re
import tarfile
import unittest


ROOT = Path(__file__).resolve().parents[1]
EXPORTS = {
    "CVP8N_SDR": "IR100x/CVP8N_SDR/CVP8N-export-2026-12-10T18_22_18.tar.gz",
    "CVP1N_SDR": "IR1101/CVP1N_SDR/CVP1N-export-2026-12-11T15_05_45.tar.gz",
    "CVP2N_SDR": "IR18xx/CVP2N_SDR/CVP2N-export-2026-12-10T21_49_47.tar.gz",
    "CVP1N_TE_SDR": "IR1101/CVP_apps/CVP1N_TE_SDR/CVP1nTE-export-2026-12-11T15_07_35.tar.gz",
}
MINIMUM_VERSIONS = {
    "CVP8N_SDR": ("26.2.1", "26.2.1"),
    "CVP1N_SDR": ("20.18.1", "20.18.1"),
    "CVP2N_SDR": ("20.18.1", "20.18.1"),
    "CVP1N_TE_SDR": ("20.18.2", "20.18.2"),
}


def walk(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from walk(child)
    elif isinstance(value, list):
        for child in value:
            yield from walk(child)


class SdRoutingExportsTest(unittest.TestCase):
    def test_catalog_exports(self):
        selector = (ROOT / "catalog-selector.html").read_text()
        for catalog, relative in EXPORTS.items():
            with self.subTest(catalog=catalog):
                minimum, displayed_minimum = MINIMUM_VERSIONS[catalog]
                band_enabled = False
                package = ROOT / relative
                self.assertLess(package.stat().st_size, 5_000_000)
                with tarfile.open(package, "r:gz") as archive:
                    members = archive.getmembers()
                    self.assertLessEqual(len(members), 1000)
                    self.assertLessEqual(sum(item.size for item in members), 50_000_000)
                    documents = {}
                    for member in members:
                        entry = PurePosixPath(member.name)
                        self.assertFalse(entry.is_absolute())
                        self.assertNotIn("..", entry.parts)
                        self.assertTrue(member.isfile())
                        if entry.suffix == ".json":
                            documents[member.name] = json.load(archive.extractfile(member))

                main = next(value for name, value in documents.items()
                            if name.endswith("/data/megajson.json"))
                metadata = documents["catalog/catalog_metadata.json"]
                group_metadata = next(value for name, value in documents.items()
                                      if name.endswith("/metadata.json"))
                self.assertEqual(main["solution"], "sd-routing")
                self.assertEqual(metadata["solution"], ["sd-routing"])
                self.assertEqual(metadata["groups"][0]["name"], main["name"])
                self.assertEqual(metadata["minVManageVersion"], minimum)
                self.assertEqual(group_metadata["vmanage_min_version"], minimum)
                self.assertIn(relative, selector)
                self.assertIn(f'{catalog}: "{displayed_minimum}"', selector)

                band_parcels = [item for item in walk(main)
                                if item.get("parcelType") == "cellular-bandselect"]
                self.assertTrue(band_parcels)
                for parcel in band_parcels:
                    self.assertEqual(parcel["data"]["enable"]["optionType"], "global")
                    self.assertIs(parcel["data"]["enable"]["value"], band_enabled)

                # Export metadata repeats field values as encoded JSON.
                fields = json.loads(metadata["details"]["fields"])
                for item in walk(fields):
                    if "cellular-bandselect" in item.get("parcel", "") and item.get("name") == "enable":
                        self.assertIs(item["value"], band_enabled)

                for item in walk(main):
                    password = item.get("password")
                    if isinstance(password, dict) and "value" in password:
                        self.assertEqual(password.get("optionType"), "variable")
                        self.assertIn("{{", password["value"])
                        self.assertFalse(password.get("default"))
                    config = item.get("config")
                    if isinstance(config, str):
                        self.assertIsNone(re.search(r"\bband-select\b", config, re.IGNORECASE))


if __name__ == "__main__":
    unittest.main()
