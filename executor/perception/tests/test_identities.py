from __future__ import annotations

import shutil
import tempfile
import unittest
from dataclasses import replace
from pathlib import Path
from unittest import mock

import cv2
import numpy as np

from executor.device.base import Frame
from executor.perception import BasePage, Perception
from executor.perception.identity import CommandTemplate, default_identity_root
from executor.domain import FormationSlotPlan
from executor.perception.readiness import readiness_gaps
from executor.perception.regions import cn
from executor.perception.tests.fixtures import ROOT, isolated_perception, load_frame, reject_ocr_imports


def paste_buster_type_icon(image: np.ndarray) -> None:
    patch = cv2.imdecode(np.fromfile(str(cn.TEMPLATE_DIR / 'command_buster.png'), dtype=np.uint8),
                         cv2.IMREAD_COLOR)
    image[540:590, 81:176] = patch


class IdentityTest(unittest.TestCase):
    def setUp(self) -> None:
        self.perception = isolated_perception(self.addCleanup)

    def test_identity_root_uses_desktop_app_data_override(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with mock.patch.dict('os.environ', {'HUGOFGO_DATA_ROOT': directory}, clear=True):
                self.assertEqual(Path(directory) / 'CN', default_identity_root())
            with mock.patch.dict('os.environ', {'HUGOFGO_DATA_ROOT': directory, 'HUGOFGO_REGION': 'JP'}, clear=True):
                self.assertEqual(Path(directory) / 'JP', default_identity_root())

    def test_support_candidate_includes_servant_and_craft_essence(self) -> None:
        observation = self.perception.read(
            load_frame('captures/2026-11-20/key/support-select-correct-ce.png'))

        self.assertIs(BasePage.SUPPORT, observation.base_page)
        candidate = observation.control('助战卡片第2行').support
        self.assertIsNotNone(candidate)
        self.assertEqual((705000, 9403520), (candidate.svt_id, candidate.ce_id))
        self.assertEqual([704700, 705000, 704700],
                         [observation.control(f'助战卡片第{index}行').support.svt_id
                          for index in range(1, 4)])
        self.assertNotIn('support_identity', readiness_gaps(observation))

    def test_grand_support_marker_is_read_for_each_candidate_row(self) -> None:
        grand_page = self.perception.read(load_frame('captures/2026-11-20/key/163-grand-support.png'))
        mixed_page = self.perception.read(load_frame('captures/2026-11-20/key/164-current.png'))

        self.assertEqual([True, True, True], [grand_page.control(f'助战卡片第{index}行').support.grand
                                               for index in range(1, 4)])
        self.assertEqual([None, True, False], [mixed_page.control(f'助战卡片第{index}行').support.grand
                                                for index in range(1, 4)])
        three_slots = mixed_page.control('助战卡片第2行').support
        self.assertEqual({'top', 'middle', 'bottom'}, set(three_slots.grand_ce))
        self.assertIsNone(three_slots.grand_ce['middle'], '灰色牵绊礼装占位必须表示未装备')
        self.assertIsNone(three_slots.grand_bond_effect, '未装备不得误判为原本效果或 NP50%')
        self.assertEqual(['original', 'np50', None],
                         [grand_page.control(f'助战卡片第{index}行').support.grand_bond_effect
                          for index in range(1, 4)], '金色/蓝色牵绊徽章必须分别对应原本效果与 NP50%')

    def test_grand_three_slot_identities_and_bond_effects_match_real_rows(self) -> None:
        from executor.core.runner import support_matches

        requirement = FormationSlotPlan(
            slot=0, name='', svt_id=201200, role=None, support=True, grand_required=True,
            grand_ce_ids={'top': [1, 9400480], 'middle': 9300890, 'bottom': [2, 9408800]},
            grand_bond_effect='original',
        )
        self.perception.bind_formation((requirement,))
        observation = self.perception.read(load_frame('captures/2026-11-20/key/163-grand-support.png'))
        original = observation.control('助战卡片第1行').support
        np50 = observation.control('助战卡片第2行').support

        self.assertEqual({'top': 9400480, 'middle': 9300890, 'bottom': 9408800}, original.grand_ce_ids)
        self.assertTrue(support_matches(requirement, original))
        self.assertFalse(support_matches(requirement, np50), '原本效果要求不得选择 NP50% 行')
        self.assertTrue(support_matches(replace(requirement, grand_bond_effect='np50'), np50))

    def test_support_identity_works_without_generated_atlas_assets(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            perception = Perception(identity_root=Path(directory))
            try:
                observation = perception.read(
                    load_frame('captures/2026-11-20/key/support-select-correct-ce.png'))
            finally:
                perception.close()

        self.assertEqual([704700, 705000, 704700],
                         [observation.control(f'助战卡片第{index}行').support.svt_id
                          for index in range(1, 4)])
        self.assertNotIn('support_identity', readiness_gaps(observation))

    def test_support_with_another_craft_essence_is_not_a_tea_match(self) -> None:
        observation = self.perception.read(
            load_frame('captures/2026-11-20/key/support-select-wrong-ce.png'))

        candidate = observation.control('助战卡片第2行').support
        self.assertEqual((705000, 9400480), (candidate.svt_id, candidate.ce_id))
        self.assertFalse(any(control.support is not None
                             and control.support.svt_id == 705000
                             and control.support.ce_id == 9403520
                             for control in observation.controls))
    def test_bound_support_skips_unneeded_catalog_identities(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True,
                              ce='迦勒底午茶时光', ce_id=9403520),
        ))
        observation = self.perception.read(
            load_frame('captures/2026-11-20/key/support-select-wrong-ce.png'))

        candidate = observation.control('助战卡片第2行').support
        other = observation.control('助战卡片第1行').support
        self.assertEqual(705000, candidate.svt_id)
        self.assertTrue(other is None or other.svt_id is None)

    def test_rebinding_support_reloads_target_and_clears_frame_cache(self) -> None:
        frame = load_frame('captures/2026-11-20/key/support-select-wrong-ce.png')
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for kind, name in [('faces', '305900-1.png'), ('ce', '9300520.png')]:
                target = root / 'assets/atlas' / kind / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(ROOT / 'executor/perception/fixtures/identities' / kind / name, target)
            perception = Perception(identity_root=root)
            try:
                perception.bind_formation((
                    FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True, ce_id=9403520),
                ))
                first = perception.read(frame)
                other = first.control('助战卡片第1行').support
                self.assertTrue(other is None or other.svt_id is None)

                perception.bind_formation((
                    FormationSlotPlan(slot=0, name='因陀罗', svt_id=305900, support=True, ce_id=9300520),
                ))
                second = perception.read(frame)
            finally:
                perception.close()

        candidate = second.control('助战卡片第1行').support
        self.assertEqual((305900, 9300520), (candidate.svt_id, candidate.ce_id))

    def test_support_costume_face_maps_to_base_servant(self) -> None:
        """构造助战帧只验证灵衣身份归一，不作为实机验收证据。"""
        frame = load_frame('captures/2026-11-20/key/support-select-correct-ce.png')
        row = self.perception.read(frame).control('助战卡片第2行').box
        image = cv2.imdecode(np.frombuffer(frame.image, dtype=np.uint8), cv2.IMREAD_COLOR)
        costume_path = (ROOT / 'executor/perception/templates/cn/identities/faces'
                        / '500800-costume-500830.png')
        costume = cv2.imdecode(np.fromfile(str(costume_path), dtype=np.uint8), cv2.IMREAD_COLOR)
        costume = cv2.resize(costume, cn.SUPPORT_FACE_SIZE)
        x = cn.SUPPORT_FACE_SEARCH_X - cn.SUPPORT_FACE_TEMPLATE_BOX[0]
        query_y = row[3] - cn.SUPPORT_FACE_BOTTOM_OFFSET + (
            cn.SUPPORT_FACE_SEARCH_Y_OFFSET if row[3] >= cn.BASE_SIZE[1]
            else cn.SUPPORT_FACE_TEMPLATE_BOX[1])
        y = query_y - cn.SUPPORT_FACE_TEMPLATE_BOX[1]
        image[y:y + cn.SUPPORT_FACE_SIZE[1], x:x + cn.SUPPORT_FACE_SIZE[0]] = costume
        encoded = cv2.imencode('.png', image)[1].tobytes()
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='梅林', svt_id=500800, support=True),
        ))

        observation = self.perception.read(Frame(image=encoded, width=1280, height=720, captured_at=0.0))

        self.assertEqual(500800, observation.control('助战卡片第2行').support.svt_id)

    def test_command_cards_include_servant_type_and_support_identity(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        observation = self.perception.read(load_frame('captures/2026-11-20/key/card-select.png'))

        self.assertIs(BasePage.CARD, observation.base_page)
        cards = [observation.control(f'卡{index}').card for index in range(1, 6)]
        self.assertEqual([2800100, 705000, 705000, 705000, 705000],
                         [card.svt_id for card in cards])
        self.assertEqual(['quick', 'quick', 'quick', 'quick', 'arts'],
                         [card.card_type for card in cards])
        self.assertEqual([False, True, True, False, False], [card.support for card in cards])
        self.assertEqual([2, 0, 0, 1, 1], [card.servant_slot for card in cards])
        self.assertNotIn('command_card_identity', readiness_gaps(observation))

    def test_command_prefers_the_portrait_region_before_the_full_query(self) -> None:
        from executor.perception.identity import IdentityMatcher

        matcher = IdentityMatcher()
        matcher._command_templates = []
        matcher._support_tag = None
        matcher._formation_slots = {(2300900, False): 0}
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        image[500:655, 46:211] = (0, 0, 255)
        paste_buster_type_icon(image)

        with mock.patch.object(matcher, '_command_servant', return_value=2300900) as identify:
            card = matcher.command(image, (46, 415, 211, 655))

        self.assertEqual((120, 165), identify.call_args.args[0].shape)
        self.assertEqual((0, 2300900, 'buster'),
                         (card.servant_slot, card.svt_id, card.card_type))

    def test_command_color_without_a_type_icon_is_unreadable(self) -> None:
        from executor.perception.identity import IdentityMatcher

        matcher = IdentityMatcher()
        matcher._command_templates = []
        matcher._support_tag = None
        matcher._formation_slots = {(2300900, False): 0}
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        image[500:655, 46:211] = (0, 0, 255)

        with mock.patch.object(matcher, '_command_servant', return_value=2300900):
            card = matcher.command(image, (46, 415, 211, 655))

        self.assertIsNone(card)

    def test_command_falls_back_to_the_full_query_when_the_portrait_fails(self) -> None:
        from executor.perception.identity import IdentityMatcher

        matcher = IdentityMatcher()
        matcher._command_templates = []
        matcher._support_tag = None
        matcher._formation_slots = {(2300900, False): 0}
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        image[500:655, 46:211] = (0, 0, 255)
        paste_buster_type_icon(image)

        with mock.patch.object(matcher, '_command_servant', side_effect=[None, 2300900]) as identify:
            card = matcher.command(image, (46, 415, 211, 655))

        self.assertEqual(2, identify.call_count)
        self.assertEqual((210, 220), identify.call_args.args[0].shape)
        self.assertEqual(2300900, card.svt_id)

    def test_ciel_type_text_uses_the_portrait_region(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='谜之代行者C.I.E.L', svt_id=2300900),
            FormationSlotPlan(slot=1, name='梅林', svt_id=500800),
            FormationSlotPlan(slot=2, name='光之高扬斯卡娅', svt_id=604200, support=True),
        ))

        observation = self.perception.read(load_frame('captures/2026-11-25/key/card-ciel-type-text.png'))

        cards = [observation.control(f'卡{index}').card for index in range(1, 6)]
        self.assertEqual([2300900] * 5, [card.svt_id for card in cards])
        self.assertEqual([0] * 5, [card.servant_slot for card in cards])
        self.assertEqual(['quick', 'buster', 'buster', 'arts', 'arts'],
                         [card.card_type for card in cards])

    def test_command_uses_orb_when_sift_fails(self) -> None:
        from executor.perception.identity import IdentityMatcher

        matcher = IdentityMatcher()
        matcher._command_templates = []
        matcher._support_tag = None
        matcher._formation_slots = {(2300900, False): 0}
        image = np.zeros((720, 1280, 3), dtype=np.uint8)
        image[500:655, 46:211] = (0, 0, 255)
        paste_buster_type_icon(image)

        with (mock.patch.object(matcher, '_command_servant', return_value=None),
              mock.patch.object(matcher, '_command_servant_orb', return_value=2300900) as identify):
            card = matcher.command(image, (46, 415, 211, 655))

        self.assertEqual(1, identify.call_count)
        self.assertEqual(2300900, card.svt_id)

    def test_ciel_right_edge_uses_orb_fallback(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='谜之代行者C.I.E.L', svt_id=2300900),
            FormationSlotPlan(slot=1, name='梅林', svt_id=500800),
            FormationSlotPlan(slot=2, name='光之高扬斯卡娅', svt_id=604200, support=True),
        ))

        observation = self.perception.read(load_frame('captures/2026-11-25/key/card-ciel-right-edge.png'))

        cards = [observation.control(f'卡{index}').card for index in range(1, 6)]
        self.assertEqual([2300900] * 5, [card.svt_id for card in cards])
        self.assertEqual([0] * 5, [card.servant_slot for card in cards])
        self.assertEqual(['arts', 'arts', 'buster', 'quick', 'buster'],
                         [card.card_type for card in cards])

    def test_team_support_ce_uses_the_actual_support_slot(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='谜之代行者C.I.E.L', svt_id=2300900),
            FormationSlotPlan(slot=1, name='梅林', svt_id=500800),
            FormationSlotPlan(slot=2, name='光之高扬斯卡娅', svt_id=604200, support=True, ce_id=9403520),
        ))

        observation = self.perception.read(load_frame('captures/2026-11-25/key/team-ce-limit-break.png'))

        self.assertEqual(9403520, observation.field('team_support_ce').value)

    def test_battle_frontline_maps_faces_to_original_formation_slots(self) -> None:
        perception = self.perception
        perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
            FormationSlotPlan(slot=3, name='候补', svt_id=500800),
        ))

        frame = load_frame('captures/2026-11-20/key/battle-wave1.png')
        observation = perception.read(frame)
        cached = perception.read(frame)

        field = observation.field('battle_servants')
        self.assertIsNotNone(field)
        self.assertTrue(field.usable)
        self.assertEqual((0, 1, 2), field.value)
        self.assertEqual(field, cached.field('battle_servants'))
        self.assertEqual(1, perception.stats()['cache_hits'])

    def test_battle_frontline_recognizes_order_change_result(self) -> None:
        perception = self.perception
        perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
            FormationSlotPlan(slot=3, name='玛修', svt_id=800100),
        ))

        observation = perception.read(load_frame('captures/2026-11-20/key/64-order-change-done.png'))

        field = observation.field('battle_servants')
        self.assertTrue(field.usable)
        self.assertEqual((0, 1, 3), field.value)

    def test_battle_skill_icons_identify_auto_fill_candidate_without_ocr(self) -> None:
        perception = Perception(identity_root=ROOT / 'executor/perception/fixtures/identities/skill-auto-fill')
        self.addCleanup(perception.close)
        perception.bind_formation((
            FormationSlotPlan(slot=0, name='哈贝特洛特', svt_id=404200),
            FormationSlotPlan(slot=1, name='谜之代行者C.I.E.L', svt_id=2300900),
            FormationSlotPlan(slot=2, name='光之高扬斯卡娅', svt_id=604200, support=True),
            FormationSlotPlan(slot=3, name='梅林', svt_id=500800),
        ))

        for file in ('captures/2026-11-29/key/battle-merlin-auto-fill.png',
                     'captures/2026-11-29/key/battle-merlin-name-compressed.png'):
            with self.subTest(file=file), reject_ocr_imports() as imports:
                frame = load_frame(file)
                perception.read(frame)
                observation = perception.read_fields(frame, ('battle_skill_slots',))

                field = observation.field('battle_skill_slots')
                self.assertTrue(field.usable)
                self.assertEqual((3, -1, 2), field.value)
                self.assertEqual([], imports)

    def test_battle_support_mismatch_is_uncertain_not_an_empty_slot(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name=''),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))

        observation = self.perception.read(load_frame('captures/2026-11-20/key/battle-wave1.png'))

        field = observation.field('battle_servants')
        self.assertFalse(field.usable)
        self.assertIsNone(field.value)

    def test_battle_all_empty_slots_do_not_turn_unknown_faces_into_confirmations(self) -> None:
        self.perception.bind_formation(tuple(FormationSlotPlan(slot=slot, name='') for slot in range(3)))

        observation = self.perception.read(load_frame('captures/2026-11-20/key/battle-wave1.png'))

        field = observation.field('battle_servants')
        self.assertFalse(field.usable)
        self.assertIsNone(field.value)

    def test_empty_slot_command_cards_keep_color_without_guessing_identity(self) -> None:
        self.perception.bind_formation(tuple(FormationSlotPlan(slot=slot, name='') for slot in range(3)))

        observation = self.perception.read(load_frame('captures/2026-11-20/key/card-select.png'))

        cards = [observation.control(f'卡{index}').card for index in range(1, 6)]
        self.assertTrue(all(card is not None for card in cards))
        self.assertEqual([-1] * 5, [card.servant_slot for card in cards])
        self.assertEqual([None] * 5, [card.svt_id for card in cards])
        self.assertEqual(['quick', 'quick', 'quick', 'quick', 'arts'],
                         [card.card_type for card in cards])

    def test_faded_battle_portraits_are_uncertain_and_never_empty_replacements(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
            *(FormationSlotPlan(slot=slot, name='') for slot in range(3, 6)),
        ))

        observation = self.perception.read(
            load_frame('captures/2026-11-25/key/battle-faded-no-auto-fill.png'))

        field = observation.field('battle_servants')
        self.assertFalse(field.usable)
        self.assertIsNone(field.value)

    def test_command_cards_read_advantage_resist_and_neutral_markers(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='梅林', svt_id=500800, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        observation = self.perception.read(
            load_frame('captures/2026-11-19-ember/key/06-card-select.png'))
        resisted = self.perception.read(
            load_frame('captures/2026-11-19-ember/key/10-np-card-select.png'))

        self.assertIs(BasePage.CARD, observation.base_page)
        self.assertEqual(['advantage', 'neutral', 'advantage', 'neutral', 'advantage'],
                         [observation.control(f'卡{index}').card.affinity for index in range(1, 6)])
        self.assertEqual(['resist'] * 5,
                         [resisted.control(f'卡{index}').card.affinity for index in range(1, 6)])

    def test_team_skips_empty_slots_and_exposes_backline_check(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True,
                              ce='迦勒底午茶时光', ce_id=9403520),
            FormationSlotPlan(slot=1, name=''),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
            *(FormationSlotPlan(slot=slot, name='') for slot in range(3, 6)),
        ))
        self.perception.bind_mystic('atlas-260')

        observation = self.perception.read(load_frame('captures/2026-11-23/key/manual-team-04.png'))

        self.assertEqual((705000, None, 2800100), observation.field('team_servants').value)
        self.assertEqual('confirmed', observation.field('team_servants').status.value)
        self.assertEqual((None, None, None), observation.field('team_backline_servants').value)
        self.assertEqual('confirmed', observation.field('team_backline_servants').status.value)

    def test_empty_team_match_results_are_uncertain_not_an_exception(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True,
                              ce='迦勒底午茶时光', ce_id=9403520),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        with (mock.patch.object(self.perception._identities, '_load_team', return_value=[
                  CommandTemplate(705000, (), np.ones((2, 128), dtype=np.uint8))]),
              mock.patch.object(self.perception._identities, '_feature_matcher',
                                mock.Mock(knnMatch=mock.Mock(return_value=[[]])))):
            observation = self.perception.read(load_frame('captures/2026-11-20/key/team-confirm.png'))

        self.assertEqual('uncertain', observation.field('team_servants').status.value)
        self.assertEqual('uncertain', observation.field('team_support_ce').status.value)

    def test_obscured_support_card_uses_unique_support_slot(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True,
                              ce='迦勒底午茶时光', ce_id=9403520),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        observation = self.perception.read(
            load_frame('captures/2026-11-23/key/live-card-support-obscured.png'))

        card = observation.control('卡4').card
        self.assertIsNotNone(card)
        self.assertEqual((705000, 0, True, 'quick'),
                         (card.svt_id, card.servant_slot, card.support, card.card_type))

    def test_ambiguous_support_tag_resolves_slot_even_when_sift_succeeds(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True,
                              ce='迦勒底午茶时光', ce_id=9403520),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        with mock.patch.object(self.perception._identities, '_command_servant',
                               return_value=705000):
            observation = self.perception.read(
                load_frame('captures/2026-11-23/key/live-card-support-obscured.png'))

        card = observation.control('卡4').card
        self.assertIsNotNone(card)
        self.assertEqual((705000, 0, True, 'quick'),
                         (card.svt_id, card.servant_slot, card.support, card.card_type))
        own = observation.control('卡5').card
        self.assertIsNotNone(own)
        self.assertEqual((705000, 1, False, 'quick'),
                         (own.svt_id, own.servant_slot, own.support, own.card_type))

    def test_command_card_color_is_usable_without_formation_identity(self) -> None:
        observation = self.perception.read(load_frame('captures/2026-11-20/key/card-select.png'))

        self.assertEqual((2800100, -1, 'quick'),
                         (observation.control('卡1').card.svt_id,
                          observation.control('卡1').card.servant_slot,
                          observation.control('卡1').card.card_type))
        self.assertNotIn('command_card_identity', readiness_gaps(observation))

    def test_obscured_command_type_icon_is_unreadable(self) -> None:
        frame = load_frame('captures/2026-11-20/key/card-select.png')
        image = cv2.imdecode(np.frombuffer(frame.image, dtype=np.uint8), cv2.IMREAD_COLOR)
        image[350:560, 26:246] = 0
        encoded = cv2.imencode('.png', image)[1].tobytes()
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))

        observation = self.perception.read(Frame(image=encoded, width=1280, height=720, captured_at=0.0))

        self.assertIsNone(observation.control('卡1').card)
        self.assertEqual(705000, observation.control('卡4').card.svt_id)

    def test_command_catalog_loads_non_builtin_servant_from_resource_root(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            catalog = Path(directory) / 'assets/atlas/commands/100100'
            catalog.mkdir(parents=True)
            shutil.copyfile(
                ROOT / 'executor/perception/templates/cn/identities/commands/500800/2.png',
                catalog / '2.png',
            )
            perception = Perception(identity_root=Path(directory))
            perception.bind_formation((FormationSlotPlan(slot=0, name='测试从者', svt_id=100100),))
            try:
                observation = perception.read(
                    load_frame('captures/2026-11-19-ember/key/06-card-select.png'))
            finally:
                perception.close()

        self.assertEqual(100100, observation.control('卡2').card.svt_id)
        self.assertEqual(100100, observation.control('卡4').card.svt_id)
        self.assertEqual((None, -1, 'buster'),
                         (observation.control('卡1').card.svt_id,
                          observation.control('卡1').card.servant_slot,
                          observation.control('卡1').card.card_type))

    def test_command_catalog_rebinding_is_scoped_to_the_current_formation(self) -> None:
        frame = load_frame('captures/2026-11-20/key/card-select.png')
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='奥伯龙', svt_id=2800100),
        ))
        first = self.perception.read(frame)
        self.assertEqual(2800100, first.control('卡1').card.svt_id)
        self.assertEqual((None, -1, 'quick'),
                         (first.control('卡4').card.svt_id,
                          first.control('卡4').card.servant_slot,
                          first.control('卡4').card.card_type))

        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='娄希', svt_id=705000, support=True),
        ))
        second = self.perception.read(frame)

        self.assertEqual((None, -1, 'quick'),
                         (second.control('卡1').card.svt_id,
                          second.control('卡1').card.servant_slot,
                          second.control('卡1').card.card_type))
        self.assertEqual(705000, second.control('卡4').card.svt_id)

    def test_atlas_command_assets_work_across_sessions(self) -> None:
        self.perception.bind_formation((
            FormationSlotPlan(slot=0, name='梅林', svt_id=500800, support=True),
            FormationSlotPlan(slot=1, name='娄希', svt_id=705000),
            FormationSlotPlan(slot=2, name='奥伯龙', svt_id=2800100),
        ))
        observation = self.perception.read(load_frame('captures/2026-11-19-ember/key/06-card-select.png'))

        self.assertEqual((2800100, 'buster', False),
                         (observation.control('卡1').card.svt_id,
                          observation.control('卡1').card.card_type,
                          observation.control('卡1').card.support))
        self.assertEqual((500800, 'arts', True), (observation.control('卡2').card.svt_id,
                                                 observation.control('卡2').card.card_type,
                                                 observation.control('卡2').card.support))
        self.assertEqual((2800100, 'buster'), (observation.control('卡3').card.svt_id,
                                               observation.control('卡3').card.card_type))
        self.assertEqual((500800, 'arts', True), (observation.control('卡4').card.svt_id,
                                                 observation.control('卡4').card.card_type,
                                                 observation.control('卡4').card.support))
        self.assertEqual((705000, 'quick'), (observation.control('卡5').card.svt_id,
                                             observation.control('卡5').card.card_type))
        self.assertEqual([2, 0, 2, 0, 1],
                         [observation.control(f'卡{index}').card.servant_slot
                          for index in range(1, 6)])


if __name__ == '__main__':
    unittest.main()
