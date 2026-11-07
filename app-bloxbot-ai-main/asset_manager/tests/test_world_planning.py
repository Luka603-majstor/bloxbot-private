import unittest

from asset_manager.world_planning import WORLD_THEMES, create_world_blueprint


class WorldPlanningTests(unittest.TestCase):
    def test_world_blueprints_are_deterministic_connected_and_registry_complete(self) -> None:
        first = create_world_blueprint("Old Town North", "european_residential", 5, 48, 7)
        repeated = create_world_blueprint("Old Town North", "european_residential", 5, 48, 7)
        changed_seed = create_world_blueprint("Old Town North", "european_residential", 5, 48, 8)

        self.assertEqual(first, repeated)
        self.assertNotEqual(first["parcels"], changed_seed["parcels"])
        self.assertTrue(first["validation"]["valid"], first["validation"]["issues"])
        self.assertTrue(first["validation"]["connected_road_network"])
        self.assertEqual(first["validation"]["counts"], {
            "intersections": 36,
            "roads": 60,
            "parcels": 25,
        })
        self.assertEqual(
            len(first["object_registry"]["road_ids"]),
            len(set(first["object_registry"]["road_ids"])),
        )
        self.assertTrue(
            all(
                len(parcel["frontage_road_ids"]) == 4
                for parcel in first["parcels"]
            )
        )

    def test_all_supported_themes_produce_valid_blueprints(self) -> None:
        for theme in WORLD_THEMES:
            with self.subTest(theme=theme):
                result = create_world_blueprint(f"Area {theme}", theme, 2, 48, 0)
                self.assertTrue(result["validation"]["valid"], result["validation"]["issues"])
                self.assertEqual(result["status"], "planned")

    def test_world_planner_rejects_out_of_range_inputs(self) -> None:
        with self.assertRaises(ValueError):
            create_world_blueprint("Area", "unsupported", 2, 48, 0)
        with self.assertRaises(ValueError):
            create_world_blueprint("Area", "village", 1, 48, 0)
        with self.assertRaises(ValueError):
            create_world_blueprint("Area", "village", 2, 300, 0)
        with self.assertRaises(ValueError):
            create_world_blueprint("Area", "village", 2, 48, -1)


if __name__ == "__main__":
    unittest.main()
