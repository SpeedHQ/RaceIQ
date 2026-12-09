import unittest
import cv2
import numpy as np

from splat_denoise_guidance import denoise_rgb
from splat_stereo_guidance import stereo_depth


class GuidanceTests(unittest.TestCase):
    def test_noisy_static_patch_improves_without_blending_new_object(self):
        rng = np.random.default_rng(19)
        clean = np.full((96,128,3),120,dtype=np.uint8)
        samples = [np.clip(clean.astype(float)+rng.normal(0,6,clean.shape),0,255).astype('uint8') for _ in range(3)]
        samples[0][32:64,32:64] = 240
        result = denoise_rgb(samples[0],samples[1:]); roi = np.s_[:25,:]
        def mse(im): return np.mean((im[roi].astype(float)-clean[roi])**2)
        self.assertLess(mse(result),mse(samples[0])*.85)
        np.testing.assert_array_equal(result[36:60,36:60],samples[0][36:60,36:60])

    def test_textured_plane_recovers_camera_z(self):
        rng=np.random.default_rng(51); h,w=96,160
        rgb=rng.integers(0,256,(h,w,3),dtype=np.uint8); V=np.eye(4)
        K=np.array([[120.,0,w/2],[0,120.,h/2],[0,0,1.]])
        neighbors=[]
        for t in (-.5,-.25,.25,.5):
            view=V.copy(); view[0,3]=t
            image=cv2.warpAffine(rgb,np.float32([[1,0,120*t/5],[0,1,0]]),(w,h))
            neighbors.append((image,K,view))
        y,x=np.mgrid[8:h:8,8:w:8]; anchors=np.column_stack((x.ravel(),y.ravel(),np.full(x.size,5.)))
        z=stereo_depth(rgb,K,V,neighbors,anchors)[16:-16,20:-20]; good=z[z>0]
        self.assertGreater(good.size,z.size*.1); self.assertAlmostEqual(float(np.median(good)),5,delta=.35)
        self.assertFalse(stereo_depth(rgb,K,V,[],anchors).any())


if __name__=='__main__': unittest.main()
