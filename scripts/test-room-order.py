"""Test card order validation without importing Home Assistant."""
import ast
import pathlib
import re

path = pathlib.Path(__file__).resolve().parents[1] / "custom_components/dwains_dashboard/area_commands.py"
tree = ast.parse(path.read_text(encoding="utf-8"))
fn = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "_valid_room_card_order")
ns = {"re": re}
exec(compile(ast.Module(body=[fn], type_ignores=[]), str(path), "exec"), ns)
valid = ns["_valid_room_card_order"]
assert valid([])
assert valid(["entity:fan.zhimi_air", "card:entities.yaml", "card:custom:mini-humidifier.yaml"])
assert not valid(["entity:fan.zhimi_air", "entity:fan.zhimi_air"])
assert not valid(["card:../entities.yaml"])
assert not valid(["card:x\\y.yaml"])
assert not valid(["card:x\x00.yaml"])
assert not valid(["entity:fan/other"])
assert not valid(["card:entities"])
assert not valid([1])
assert not valid("card:entities.yaml")
print("OK backend mixed room order validation")
