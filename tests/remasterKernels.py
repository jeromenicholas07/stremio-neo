"""The small Python.h that Neo builds the AI's kernels with (downloads/ai/kernels) against
Python's own. By hand, with a Python 3.13 that has its headers, and triton (Neo's own has none):
python tests/remasterKernels.py [folder of Neo's Python]"""

import os
import re
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
OURS = os.path.join(HERE, "..", "downloads", "ai", "kernels")
REAL = os.path.join(sys.base_prefix, "include")
NEO = sys.argv.pop(1) if len(sys.argv) > 1 else sys.base_prefix
sys.dont_write_bytecode = True

import triton  # noqa: E402

TRITON = os.path.dirname(triton.__file__)
TCC = os.path.join(TRITON, "runtime", "tcc", "tcc.exe")
TYPE = "ob_base tp_name tp_basicsize tp_itemsize tp_dealloc tp_vectorcall_offset tp_repr tp_as_number tp_hash tp_as_buffer tp_flags tp_doc tp_traverse tp_weaklistoffset tp_methods tp_base tp_dict tp_dictoffset tp_init tp_alloc tp_new tp_free tp_is_gc tp_bases tp_mro tp_cache tp_subclasses tp_weaklist tp_del tp_version_tag tp_finalize tp_vectorcall tp_watched tp_versions_used"
MODULE = "m_base m_name m_doc m_size m_methods m_slots m_traverse m_clear m_free"
OBJECT = "ob_refcnt ob_type"
METHOD = "ml_name ml_meth ml_flags ml_doc"


def layouts(include):
    lines = [f'printf("{kind}.{field} %d %d\\n", (int)offsetof({kind}, {field}), (int)sizeof((({kind} *)0)->{field}));'
             for kind, fields in (("PyTypeObject", TYPE), ("PyModuleDef", MODULE), ("PyObject", OBJECT), ("PyMethodDef", METHOD)) for field in fields.split()]
    lines += [f'printf("{kind} %d\\n", (int)sizeof({kind}));' for kind in ("PyTypeObject", "PyModuleDef", "PyVarObject", "Py_ssize_t", "PyGILState_STATE")]
    lines += ['printf("flags %d %d %x %d\\n", METH_VARARGS, PYTHON_API_VERSION, (unsigned)Py_TPFLAGS_LONG_SUBCLASS, (int)Py_TPFLAGS_DEFAULT);',
              "static struct PyModuleDef m = {PyModuleDef_HEAD_INIT, \"x\"}; static PyTypeObject t = {PyVarObject_HEAD_INIT(NULL, 7)};",
              'printf("starts at %llx %llx %d\\n", (long long)((PyObject *)&m)->ob_refcnt, (long long)((PyObject *)&t)->ob_refcnt, (int)((PyVarObject *)&t)->ob_size);']
    with tempfile.TemporaryDirectory() as folder:
        source, program = os.path.join(folder, "a.c"), os.path.join(folder, "a.exe")
        with open(source, "w") as file:
            file.write("#include <stddef.h>\n#include <stdio.h>\n#include <Python.h>\nint main() {\n" + "\n".join(lines) + "\nreturn 0; }\n")
        subprocess.run([TCC, source, "-D_Py_USE_GCC_BUILTIN_ATOMICS", f"-I{include}", "-o", program, "-lpython313", f"-L{sys.base_prefix}"], check=True)
        return subprocess.run([program], capture_output=True, text=True, check=True, env={**os.environ, "PATH": sys.base_prefix + os.pathsep + os.environ["PATH"]}).stdout


class Header(unittest.TestCase):
    def test_every_layout_is_pythons(self):
        self.maxDiff = None
        ours, real = (layouts(place).splitlines() for place in (OURS, REAL))
        self.assertGreater(len(real), 50)
        self.assertEqual(ours[:-1], real[:-1])
        # The real headers take tcc for a 32 bit compiler here: held against this very Python.
        import ctypes

        forever = ctypes.c_ssize_t.from_address(id(None)).value
        self.assertEqual(ours[-1], f"starts at {forever:x} {forever:x} 7")

    def test_neos_python_has_every_function(self):
        import ctypes

        library = ctypes.WinDLL(os.path.join(NEO, "python313.dll"))
        with open(os.path.join(OURS, "Python.h")) as file:
            names = re.findall(r"^PyAPI_(?:FUNC|DATA)\([^)]*\) (\w+)", file.read(), re.M)
        self.assertGreater(len(names), 35)
        self.assertEqual([name for name in names if not hasattr(library, name)], [])


if __name__ == "__main__":
    unittest.main()
